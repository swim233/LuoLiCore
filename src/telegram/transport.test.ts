import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createSecureServer } from 'node:http2';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { Agent, request } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTelegramTransport,
  encodeMultipart,
  formParts,
  UploadStalledError,
  type RequestKind,
  type TelegramTimeouts,
  type TelegramTransport,
} from './transport.js';

// 到 Telegram 的连接池（ADR-0024）：本地 HTTP 服务模拟连接挂住、读得慢；时限都调小

const running: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

/** 本地服务：记下每个请求用的是第几条连接、HTTP 版本，处理交给 handler */
async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const seen: Array<{ connection: number; version: string }> = [];
  const ids = new WeakMap<object, number>();
  let next = 1;
  const server = createServer((request, response) => {
    seen.push({ connection: ids.get(request.socket) ?? 0, version: request.httpVersion });
    handler(request, response);
  });
  server.on('connection', (socket) => ids.set(socket, next++));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  running.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** 接了 TCP 就不再说话的 HTTPS 服务：TLS 握手一直不完成，请求卡在建立连接 */
async function stuckServer() {
  let connections = 0;
  const server = createTcpServer(() => void connections++);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  running.push(async () => void server.close());
  return {
    url: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
    connections: () => connections,
  };
}

function transport(timeouts: Partial<TelegramTimeouts>): TelegramTransport {
  const created = createTelegramTransport(timeouts);
  running.push(() => created.close());
  return created;
}

/** 读完请求体，回一个 JSON */
const answer = (request: IncomingMessage, response: ServerResponse) => {
  request.resume();
  request.on('end', () => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true,"result":true}');
  });
};

const json = { kind: 'json' as const, text: '{}' };

/** 一个 bytes 字节的上传 */
const uploadOf = (bytes: number) =>
  encodeMultipart([
    { name: 'chat_id', value: '1' },
    {
      name: 'document',
      filename: 'a.bin',
      mediaType: 'application/zip',
      data: new Uint8Array(bytes),
    },
  ]);

describe('普通的请求', () => {
  it('只用 HTTP/1.1：对面同时提供 HTTP/2 和 HTTP/1.1（HTTPS，ALPN 协商）时协商出来是 http/1.1', async () => {
    // 仅供测试的自签证书（CN=localhost），测试期间加进默认信任的证书里，结束时恢复
    const cert = readFileSync(new URL('./test-tls-localhost.cert.pem', import.meta.url), 'utf8');
    const key = readFileSync(new URL('./test-tls-localhost.key.pem', import.meta.url), 'utf8');
    const trusted = getCACertificates('default');
    setDefaultCACertificates([...trusted, cert]);
    running.push(async () => setDefaultCACertificates(trusted));
    const protocols: Array<string | false | null> = [];
    const server = createSecureServer({ key, cert, allowHTTP1: true }, (req, res) => {
      protocols.push((req.socket as TLSSocket).alpnProtocol);
      res.end(`{"ok":true,"result":"${req.httpVersion}"}`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    running.push(async () => {
      await new Promise((resolve) => server.close(resolve));
    });
    const url = `https://localhost:${(server.address() as AddressInfo).port}/getMe`;

    // 对照：允许 HTTP/2 的 undici 在这台服务上协商出来是 h2（undici 8 默认就是这样），服务确实两种都提供
    const h2 = new Agent({ allowH2: true });
    running.push(() => h2.destroy());
    expect(await (await request(url, { dispatcher: h2 })).body.text()).toBe(
      '{"ok":true,"result":"2.0"}',
    );
    // 给 Telegram 用的连接池：http/1.1
    const client = transport({ requestMs: 2000 });
    expect(await client.post(url, json, { kind: 'plain' })).toEqual({
      status: 200,
      text: '{"ok":true,"result":"1.1"}',
    });
    expect(protocols).toEqual(['h2', 'http/1.1']);
  });

  it('不回应：requestMs 以后报错，那条连接销毁，下一个请求用新的连接', async () => {
    let first = true;
    const server = await serve((request, response) => {
      if (first) {
        first = false;
        request.resume();
        return;
      }
      answer(request, response);
    });
    const client = transport({ requestMs: 200 });

    const started = Date.now();
    await expect(client.post(`${server.url}/a`, json, { kind: 'plain' })).rejects.toMatchObject({
      code: 'UND_ERR_HEADERS_TIMEOUT',
    });
    expect(Date.now() - started).toBeLessThan(1500);
    expect((await client.post(`${server.url}/b`, json, { kind: 'plain' })).status).toBe(200);
    const [hung, next] = server.seen;
    expect(next!.connection).not.toBe(hung!.connection);
  });

  it('一个请求挂住时，别的请求照常（各用各的连接）', async () => {
    const server = await serve((request, response) => {
      if (request.url === '/hang') return void request.resume();
      answer(request, response);
    });
    const client = transport({ requestMs: 5000 });

    const hung = client.post(`${server.url}/hang`, json, { kind: 'plain' });
    hung.catch(() => {});
    const started = Date.now();
    expect((await client.post(`${server.url}/ok`, json, { kind: 'plain' })).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('长轮询的时限是它的等待时间加 pollGraceMs，不是 requestMs', async () => {
    const server = await serve((request) => void request.resume());
    const client = transport({ requestMs: 200, pollGraceMs: 300 });

    const started = Date.now();
    await expect(
      client.post(`${server.url}/getUpdates`, json, { kind: 'poll', waitSeconds: 1 }),
    ).rejects.toMatchObject({ code: 'UND_ERR_HEADERS_TIMEOUT' });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(1200);
    expect(elapsed).toBeLessThan(3000);
  });

  it.for(['confirm', 'start'] as const)(
    '从头到尾有时限的（%s）：没有回音、卡在建立连接都算，重试时另建一条',
    async (kind) => {
      let first = true;
      const server = await serve((request, response) => {
        if (!first) return answer(request, response);
        first = false;
        request.resume();
      });
      const stuck = await stuckServer();
      const client = transport({
        confirmMs: 4000,
        startMs: 4000,
        [`${kind}Ms`]: 200,
        connectMs: 5000,
        requestMs: 5000,
      });
      // 调用方自己的信号一直没有中止
      const { signal } = new AbortController();
      const post = (url: string) => client.post(url, json, { kind }, signal);

      for (const url of [server.url, stuck.url, stuck.url]) {
        const started = Date.now();
        await expect(post(url)).rejects.toMatchObject({ name: 'TimeoutError' });
        expect(Date.now() - started).toBeLessThan(2000);
      }
      // 重试的那次另建一条，不排在卡住的那条后面
      expect(stuck.connections()).toBe(2);
      expect((await post(server.url)).status).toBe(200);
    },
  );

  it('拉取一次接一次都用同一条连接，不和别的请求混用；失败以后换一条', async () => {
    let hang = false;
    const server = await serve((request, response) =>
      hang ? void request.resume() : answer(request, response),
    );
    const client = transport({ confirmMs: 200 });
    const poll = () => client.post(server.url, json, { kind: 'poll', waitSeconds: 30 });
    const confirm = () => client.post(server.url, json, { kind: 'confirm' });

    await client.post(server.url, json, { kind: 'plain' });
    await poll();
    await confirm();
    await poll();
    const [other, ...polls] = server.seen.map(({ connection }) => connection);
    expect(new Set(polls).size).toBe(1);
    expect(polls).not.toContain(other);

    hang = true;
    await expect(confirm()).rejects.toMatchObject({ name: 'TimeoutError' });
    hang = false;
    await confirm();
    expect(polls).not.toContain(server.seen.at(-1)!.connection);
  });

  it('别的请求一个接一个时也用同一条连接（取文件信息以后接着下载），不各建一条', async () => {
    const server = await serve(answer);
    const client = transport({});

    await client.post(server.url, json, { kind: 'plain' });
    await client.get(server.url, 1000);
    await client.post(server.url, json, { kind: 'plain' });
    await client.post(server.url, json, { kind: 'plain' });
    expect(new Set(server.seen.map(({ connection }) => connection)).size).toBe(1);
  });

  it('被中止：马上抛出中止的原因，卡在建立连接时也一样（undici 自己要等到建不成）', async () => {
    const hung = await serve((request) => void request.resume());
    const stuck = await stuckServer();
    const client = transport({ requestMs: 5000, connectMs: 5000 });
    const kinds: RequestKind[] = [
      { kind: 'plain' },
      { kind: 'start' },
      { kind: 'confirm' },
      { kind: 'poll', waitSeconds: 30 },
    ];

    for (const { url } of [hung, stuck]) {
      for (const kind of kinds) {
        const controller = new AbortController();
        const started = Date.now();
        const pending = client.post(url, json, kind, controller.signal);
        setTimeout(() => controller.abort(), 50);
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(Date.now() - started).toBeLessThan(2000);
      }
      // 下载同样
      const started = Date.now();
      await expect(client.get(url, 100, AbortSignal.timeout(50))).rejects.toMatchObject({
        name: 'TimeoutError',
      });
      expect(Date.now() - started).toBeLessThan(2000);
    }
  });
});

describe('上传看进展', () => {
  it('对方不再读（连接的缓冲满了）：uploadStallMs 没有进展就中止（UploadStalledError），不等 undici 的时限', async () => {
    // 不读请求体：本机连接两头的缓冲加起来远小于 32 MB，塞满以后就交不出去了
    const server = await serve(() => {});
    const client = transport({ uploadStallMs: 300, uploadResponseMs: 5000, requestMs: 5000 });

    const started = Date.now();
    const error = await client
      .post(`${server.url}/sendDocument`, uploadOf(32 * 1024 * 1024), { kind: 'upload' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UploadStalledError);
    expect((error as Error).message).toContain('没有进展');
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('请求体交完了、一直没有回应：uploadResponseMs 以后中止', async () => {
    const server = await serve((request) => void request.resume());
    const client = transport({ uploadStallMs: 5000, uploadResponseMs: 300, requestMs: 5000 });

    const started = Date.now();
    const error = await client
      .post(`${server.url}/sendPhoto`, uploadOf(1000), { kind: 'upload' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UploadStalledError);
    expect((error as Error).message).toContain('没有回应');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('对方读得慢、但一直在读：不算停住，照常发完（整个上传的时间远长于停住的门槛）', async () => {
    // 每读一块停 20 毫秒（比本机连接慢得多），24 MB 要好几秒，远长于 1.5 秒的门槛：上传期间不跟着进展更新的话
    // 一定会被当成停住。系统的发送缓冲腾出一半才让程序接着写，进展是一阵一阵的，两阵之间最多「缓冲的一半 ÷
    // 速度」，本机上不到一秒
    let received = 0;
    let pauses = 0;
    const server = await serve((request, response) => {
      request.on('data', (chunk: Buffer) => {
        received += chunk.length;
        pauses++;
        request.pause();
        setTimeout(() => request.resume(), 20);
      });
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, result: received }));
      });
    });
    const stallMs = 1500;
    const client = transport({ uploadStallMs: stallMs, uploadResponseMs: 3000, requestMs: 5000 });
    const body = uploadOf(24 * 1024 * 1024);

    const started = Date.now();
    const response = await client.post(`${server.url}/sendDocument`, body, { kind: 'upload' });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toEqual({ ok: true, result: body.length });
    // 确实一直在停一停地读，而且前后用了好几个门槛的时间
    expect(pauses).toBeGreaterThan(100);
    expect(Date.now() - started).toBeGreaterThan(3 * stallMs);
  }, 30_000);

  it('被中止：抛出中止的原因，不算停住', async () => {
    const server = await serve(() => {});
    const client = transport({ uploadStallMs: 5000, uploadResponseMs: 5000 });
    const controller = new AbortController();

    const pending = client.post(
      `${server.url}/sendPhoto`,
      uploadOf(1000),
      { kind: 'upload' },
      controller.signal,
    );
    setTimeout(() => controller.abort(new Error('工具超时')), 50);
    await expect(pending).rejects.toThrow('工具超时');
  });
});

describe('下载', () => {
  it('取得到；状态码不对、超过上限的不读完；不回应时 requestMs 以后报错', async () => {
    const server = await serve((request, response) => {
      if (request.url === '/ok') return void response.end('hello');
      if (request.url === '/big') return void response.end(Buffer.alloc(2000));
      if (request.url === '/gone') return void response.writeHead(404).end();
      // 不回应
    });
    const client = transport({ requestMs: 300 });

    expect(await client.get(`${server.url}/ok`, 100)).toEqual({
      status: 200,
      data: Buffer.from('hello'),
    });
    expect(await client.get(`${server.url}/big`, 100)).toEqual({ status: 200, tooLarge: true });
    expect(await client.get(`${server.url}/gone`, 100)).toEqual({ status: 404 });
    const started = Date.now();
    await expect(client.get(`${server.url}/hang`, 100)).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe('multipart 的写法', () => {
  it('解析得回来：字段、文件名、类型、字节；名字里的换行和引号写成 %0A、%22，值里的换行写成 CRLF', async () => {
    const data = new Uint8Array([0, 1, 2, 255]);
    const body = encodeMultipart([
      { name: 'chat_id', value: '-1001' },
      { name: 'caption', value: '第一行\n第二行' },
      { name: 'photo', filename: '猫 "1".jpg', mediaType: 'image/jpeg', data },
      { name: 'line\nbreak', value: 'x' },
    ]);
    const bytes = Buffer.concat(body.chunks);
    expect(bytes.length).toBe(body.length);
    // 文件的字节原样是其中一段，没有复制
    expect(body.chunks).toContain(data);

    const form = await new Response(bytes, {
      headers: { 'content-type': body.contentType },
    }).formData();
    expect(form.get('chat_id')).toBe('-1001');
    expect(bytes.toString('utf8')).toContain('name="line%0Abreak"');
    expect(form.get('caption')).toBe('第一行\r\n第二行');
    const photo = form.get('photo') as File;
    // 解析时 %22 又换回了引号
    expect(photo.name).toBe('猫 "1".jpg');
    expect(bytes.toString('utf8')).toContain('filename="猫 %221%22.jpg"');
    expect(photo.type).toBe('image/jpeg');
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(data);
  });

  it('基类自己拼的 FormData（我们不走的那几条路）照样编得出来', async () => {
    const form = new FormData();
    form.append('chat_id', '1');
    form.append('document', new Blob([new Uint8Array([7, 8])], { type: 'text/plain' }), 'a.txt');
    const body = encodeMultipart(await formParts(form));

    const parsed = await new Response(Buffer.concat(body.chunks), {
      headers: { 'content-type': body.contentType },
    }).formData();
    expect(parsed.get('chat_id')).toBe('1');
    const file = parsed.get('document') as File;
    expect(file.name).toBe('a.txt');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([7, 8]));
  });
});
