import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Agent, request, type Dispatcher } from 'undici';

// 到 Telegram 的请求走自己的连接池（ADR-0024）：只用 HTTP/1.1，每种请求有自己的时限，上传看进展。
// 起因：Node 自带的 fetch 和 api.telegram.org 协商成 HTTP/2，bot 的全部请求共用一条连接；这条连接在代理那一段
// 断了以后程序没发现，之后的请求都挂在上面，要等 undici 默认的 300 秒才报错（长轮询 5 分钟收不到消息，发文件的
// 上传一直等到工具的 180 秒时限）。HTTP/1.1 下一条连接同时只走一个请求：一个请求挂住、超时，只有它那条连接
// 被销毁，别的请求各用各的连接，下一个请求用新的连接。
// 用项目依赖里的 undici（不是 Node 自带的那一份：不同版本的 Agent 和 fetch 不能混用），不改全局的 dispatcher
// （模型的请求、安全请求、服务层不受影响）。

/** 各种请求的时限（毫秒） */
export type TelegramTimeouts = {
  /** 建立连接（TCP、TLS）最多多久 */
  connectMs: number;
  /** 长轮询（getUpdates）：等响应头的时限是它自己的等待时间（timeout 秒）再加这么多 */
  pollGraceMs: number;
  /** 确认的那次拉取（见 adapter.ts）：从头到尾最多多久，建立连接、连上了不回应的都算 */
  confirmMs: number;
  /** 启动时的两个请求（getMe、deleteWebhook）：同上 */
  startMs: number;
  /** 别的请求（发字、发送的状态、取文件信息等）：等响应头、读响应体各最多多久；下载文件整个最多多久 */
  requestMs: number;
  /** 上传文件：这么久没有进展（请求体一块都没再交出去）算停住 */
  uploadStallMs: number;
  /**
   * 上传文件：请求体全部交出去以后等响应头的基础时限；另外加上还在连接的缓冲里的部分以每秒 64 KB 发走的时间
   * （按请求体的大小算，最多算 5 MB，见 upload）
   */
  uploadResponseMs: number;
};

const defaultTelegramTimeouts: Readonly<TelegramTimeouts> = Object.freeze({
  connectMs: 10_000,
  pollGraceMs: 15_000,
  confirmMs: 6_000,
  startMs: 10_000,
  requestMs: 30_000,
  uploadStallMs: 45_000,
  uploadResponseMs: 30_000,
});

/** 请求体交完时可能还在连接的缓冲里没发走的最多多少字节（Linux 的发送缓冲最大 4 MB，再加点余量） */
const bufferedAllowanceBytes = 5 * 1024 * 1024;
/** 算缓冲里的部分发走要多久时用的慢速度（字节每毫秒，64 KB/s） */
const slowBytesPerMs = (64 * 1024) / 1000;

/** 请求体：JSON 的文字，或者编好的 multipart（几段字节，交出去时再切小块，不拼成一整块） */
export type TelegramBody =
  | { kind: 'json'; text: string }
  | { kind: 'multipart'; contentType: string; chunks: readonly Uint8Array[]; length: number };

/** multipart 里的一项：普通的字段，或者上传的文件 */
export type FormPart =
  | { name: string; value: string }
  | { name: string; filename: string; mediaType: string; data: Uint8Array };

/** 上传停住了（没有进展、或者交完以后迟迟没有响应头）：上传被中止 */
export class UploadStalledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadStalledError';
  }
}

/** 一次请求的种类：决定时限 */
export type RequestKind =
  /** 长轮询，带着它自己的等待时间（秒） */
  | { kind: 'poll'; waitSeconds: number }
  /** 确认的那次拉取、启动时的两个请求：从头到尾有时限 */
  | { kind: 'confirm' }
  | { kind: 'start' }
  /** 上传文件：看进展 */
  | { kind: 'upload' }
  /** 别的 */
  | { kind: 'plain' };

export type TelegramTransport = ReturnType<typeof createTelegramTransport>;

/** GET 的结果：状态码，成功时是响应体，太大时没有 */
type Fetched = { status: number; data?: Buffer; tooLarge?: true };

/** 交请求体时一次交出去多少字节（上传时进展的粒度） */
const sliceBytes = 64 * 1024;

/**
 * 给 Telegram 用的连接池和三种请求：
 * - post：POST 一个请求、读完响应（状态码和文字）。时限照种类：长轮询等响应头 waitSeconds 秒加 pollGraceMs；
 *   确认的那次拉取从头到尾 confirmMs，启动时的两个从头到尾 startMs；别的等响应头、读响应体各 requestMs；上传见
 *   upload。超时、出错时 undici 销毁那条连接，下一个请求用新的连接；
 * - get：GET 一个地址（下载收到的文件），整个最多 requestMs，可以更早中止，响应体最多读 maxBytes；
 * - close：关掉连接池（进行中的请求以出错结束）。
 * post、get 读完响应以后让出一轮（nextTurn）再返回：响应刚收完时那条连接还被算作忙着，马上发下一个请求（取完文件信息
 * 就下载）会另建一条。
 * 被 signal 中止时抛出中止的原因（undici 的做法），超时、网络错误抛 undici 的错误，由调用方换成适配器的错误类
 */
export function createTelegramTransport(timeouts: Partial<TelegramTimeouts> = {}) {
  const limits: TelegramTimeouts = { ...defaultTelegramTimeouts, ...timeouts };
  const options: Agent.Options = {
    // 只用 HTTP/1.1：一条连接同时只走一个请求，坏了只连累它上面那一个
    allowH2: false,
    connect: { timeout: limits.connectMs },
    headersTimeout: limits.requestMs,
    bodyTimeout: limits.requestMs,
  };
  const agent = new Agent(options);
  // 拉取更新另用一份，只留一条连接，一次接一次都走它。混在一起的话，刚用完的那条可能先被别的请求占走，它换到的另一条
  // 多半早就断开了：确认的那次要新建连接，在代理后面多花约一秒，偶尔还卡住，回复就跟着晚
  const createPollAgent = () => new Agent({ ...options, connections: 1 });
  let pollAgent = createPollAgent();

  async function post(
    url: string,
    body: TelegramBody,
    kind: RequestKind,
    signal?: AbortSignal,
  ): Promise<{ status: number; text: string }> {
    if (kind.kind === 'upload' && body.kind === 'multipart') return upload(url, body, signal);
    const headersTimeout =
      kind.kind === 'poll' ? kind.waitSeconds * 1000 + limits.pollGraceMs : limits.requestMs;
    let deadline: AbortSignal | undefined;
    if (kind.kind === 'confirm') deadline = AbortSignal.timeout(limits.confirmMs);
    if (kind.kind === 'start') deadline = AbortSignal.timeout(limits.startMs);
    const ending = signal && deadline ? AbortSignal.any([signal, deadline]) : (signal ?? deadline);
    const polling = kind.kind === 'poll' || kind.kind === 'confirm';
    const exchange = async () => {
      const response = await request(url, {
        dispatcher: polling ? pollAgent : agent,
        method: 'POST',
        ...encode(body),
        headersTimeout,
        bodyTimeout: limits.requestMs,
        ...(ending ? { signal: ending } : {}),
      });
      const text = await response.body.text();
      await nextTurn();
      return { status: response.statusCode, text };
    };
    try {
      return await (ending ? untilAborted(exchange(), ending) : exchange());
    } catch (error) {
      if (polling) {
        // 换一份新的：卡在建立连接的那条占着唯一的位置，要等满 connectMs 才让出来
        void pollAgent.destroy();
        pollAgent = createPollAgent();
      }
      throw error;
    }
  }

  /**
   * 上传：请求体切成 64 KB 的小块交给 undici。undici 写进连接，连接的缓冲满了就停下、等腾出地方再要下一块，所以
   * 「交出去」跟着连接真的在发走；连接断了（对面不再确认）时缓冲一直满着，一块都交不出去。
   * - uploadStallMs 里一块都没再交出去：停住；
   * - 全部交出去以后，uploadResponseMs 加上「缓冲里还剩的部分（请求体的大小，最多 5 MB）以 64 KB/s 发走的时间」
   *   里还没有响应头：停住（小文件全进了缓冲、连接其实是坏的，就是这种）。
   * 停住时中止（UploadStalledError），那条连接随之销毁。不重发：Telegram 可能其实收到了、只是回音丢了。
   * 不误判正常的上传：系统的发送缓冲腾出一半才让程序接着写（Linux 最大 4 MB），所以进展是一阵一阵的，两阵之间
   * 最多是「2 MB ÷ 速度」；45 秒的门槛在 45 KB/s 以上都不会误判。50 MB 的文件要在工具的 180 秒里发完本来就要
   * 280 KB/s 以上
   */
  async function upload(
    url: string,
    body: Extract<TelegramBody, { kind: 'multipart' }>,
    signal?: AbortSignal,
  ): Promise<{ status: number; text: string }> {
    const stalled = new AbortController();
    let lastProgress = Date.now();
    let bodySent = false;
    async function* slices() {
      for (const chunk of body.chunks) {
        for (let at = 0; at < chunk.length; at += sliceBytes) {
          lastProgress = Date.now();
          yield chunk.subarray(at, at + sliceBytes);
        }
      }
      lastProgress = Date.now();
      bodySent = true;
    }
    const responseMs =
      limits.uploadResponseMs +
      Math.ceil(Math.min(body.length, bufferedAllowanceBytes) / slowBytesPerMs);
    const tick = Math.max(10, Math.min(1000, limits.uploadStallMs / 4, responseMs / 4));
    const watchdog = setInterval(() => {
      const idle = Date.now() - lastProgress;
      if (!bodySent && idle > limits.uploadStallMs) {
        stalled.abort(new UploadStalledError(`上传 ${limits.uploadStallMs} 毫秒没有进展`));
      } else if (bodySent && idle > responseMs) {
        stalled.abort(new UploadStalledError(`上传完 ${responseMs} 毫秒没有回应`));
      }
    }, tick);
    watchdog.unref();
    try {
      const response = await request(url, {
        dispatcher: agent,
        method: 'POST',
        headers: { 'content-type': body.contentType, 'content-length': String(body.length) },
        // 字节流：缓冲最多一块（Node 26 字节流默认的 highWaterMark 是 64 KB，正好一块），undici 不要时就不再往下读
        body: Readable.from(slices(), { objectMode: false }),
        // 看进展的是上面的 watchdog；undici 自己的时限只兜底
        headersTimeout: limits.uploadStallMs + responseMs,
        bodyTimeout: limits.requestMs,
        signal: signal ? AbortSignal.any([signal, stalled.signal]) : stalled.signal,
      });
      clearInterval(watchdog);
      return { status: response.statusCode, text: await response.body.text() };
    } finally {
      clearInterval(watchdog);
    }
  }

  /** GET 一个地址：状态码和响应体（超过 maxBytes 时 tooLarge，不再读）；整个最多 requestMs，signal 可以更早中止 */
  function get(url: string, maxBytes: number, signal?: AbortSignal): Promise<Fetched> {
    const deadline = AbortSignal.timeout(limits.requestMs);
    const ending = signal ? AbortSignal.any([signal, deadline]) : deadline;
    return untilAborted(fetchFile(url, maxBytes, ending), ending);
  }

  async function fetchFile(url: string, maxBytes: number, signal: AbortSignal): Promise<Fetched> {
    const response = await request(url, { dispatcher: agent, method: 'GET', signal });
    if (response.statusCode < 200 || response.statusCode >= 300) {
      await response.body.dump();
      return { status: response.statusCode };
    }
    // 不读完就扔掉：undici 销毁没读完的响应体时会发一个 error 事件，先接住它
    const discard = () => {
      response.body.on('error', () => {});
      response.body.destroy();
    };
    const declared = Number(response.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      discard();
      return { status: response.statusCode, tooLarge: true };
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > maxBytes) {
        discard();
        return { status: response.statusCode, tooLarge: true };
      }
      chunks.push(chunk);
    }
    await nextTurn();
    return { status: response.statusCode, data: Buffer.concat(chunks) };
  }

  return {
    post,
    get,
    /** 关掉连接池：进行中的请求以出错结束（退出时用，那时回复都已经收尾） */
    close: async (): Promise<void> => {
      await Promise.all([agent.destroy(), pollAgent.destroy()]);
    },
  };
}

/**
 * 等 task，signal 一中止就以它的原因结束，不管 task。undici 在建立连接期间不理会中止，要等连接建好或者建不成
 * （connectMs）才结束
 */
export function untilAborted<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    void task.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** 请求头和请求体 */
function encode(body: TelegramBody): Pick<Dispatcher.RequestOptions, 'headers' | 'body'> {
  if (body.kind === 'json') {
    return { headers: { 'content-type': 'application/json' }, body: body.text };
  }
  return {
    headers: { 'content-type': body.contentType, 'content-length': String(body.length) },
    body: Buffer.concat(
      body.chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)),
    ),
  };
}

const encoder = new TextEncoder();

/**
 * 编 multipart/form-data（写法同 undici 的 FormData，也就是原来交给 fetch 的那一种）：字段的名字、文件名里的
 * 换行、回车、双引号写成 %0A、%0D、%22；字段的值里的换行一律写成 CRLF；文件的类型没有时是
 * application/octet-stream。文件的字节不复制，原样作为其中的一段
 */
export function encodeMultipart(
  parts: readonly FormPart[],
): Extract<TelegramBody, { kind: 'multipart' }> {
  const boundary = `----luoli-formdata-${randomUUID()}`;
  const escape = (text: string) =>
    text.replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22');
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    if ('data' in part) {
      chunks.push(
        encoder.encode(
          `--${boundary}\r\nContent-Disposition: form-data; name="${escape(part.name)}"; ` +
            `filename="${escape(part.filename)}"\r\n` +
            `Content-Type: ${part.mediaType || 'application/octet-stream'}\r\n\r\n`,
        ),
        part.data,
        encoder.encode('\r\n'),
      );
    } else {
      chunks.push(
        encoder.encode(
          `--${boundary}\r\nContent-Disposition: form-data; name="${escape(part.name)}"\r\n\r\n` +
            `${part.value.replace(/\r?\n|\r/g, '\r\n')}\r\n`,
        ),
      );
    }
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));
  return {
    kind: 'multipart',
    contentType: `multipart/form-data; boundary=${boundary}`,
    chunks,
    length: chunks.reduce((sum, chunk) => sum + chunk.length, 0),
  };
}

/**
 * 基类的方法自己拼的 FormData（我们没有走到的那几条路，如 postMessage 带文件）换成 multipart 的各项：
 * 文件读出字节
 */
export async function formParts(form: FormData): Promise<FormPart[]> {
  const parts: FormPart[] = [];
  for (const [name, value] of form.entries()) {
    if (typeof value === 'string') parts.push({ name, value });
    else {
      parts.push({
        name,
        filename: value.name,
        mediaType: value.type,
        data: new Uint8Array(await value.arrayBuffer()),
      });
    }
  }
  return parts;
}
