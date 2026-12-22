import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMemoryFileStore,
  fileTypes,
  isStoredToolContent,
  type FileSignature,
  type FileStore,
  type StoredToolContent,
} from '../core/index.js';
import { createRequester } from '../net/index.js';
import { closeAll, onClose, onlyLoopback, serve } from '../net/test-server.js';
import { bytes, png, samples, utf8 } from './send-files/test-files.js';
import type { SentFilesUi } from './send-files/ui.js';
import { openPanel, testService, waitUntil } from './test-kit.js';
import type { MessageEvent, MessagesResponse } from './types.js';

// 取文件的接口（GET /api/files/:name）和数据接口里发出的文件（ADR-0024）：经 Hono 的 app.request()

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

/** 各种内容特征的一份样本（文件存储只核对特征） */
const bySignature: Record<FileSignature, Uint8Array> = {
  jpeg: samples['image/jpeg'],
  png: samples['image/png'],
  webp: samples['image/webp'],
  gif: samples['image/gif'],
  'iso-media': samples['video/mp4'],
  quicktime: samples['video/quicktime'],
  webm: samples['video/webm'],
  mp3: samples['audio/mpeg'],
  ogg: samples['audio/ogg'],
  wav: samples['audio/wav'],
  flac: samples['audio/flac'],
  pdf: samples['application/pdf'],
  zip: samples['application/zip'],
  gzip: bytes([0x1f, 0x8b, 0x08, 0]),
  ole: samples['application/msword'],
  text: utf8('<p>你好</p><script>alert(1)</script>\n'),
};

/**
 * 文件存储（内存的）外面包一层，数它被怎么读：read 读了几次整个文件，stream 被调了几次、交出去多少字节
 */
function countingStore() {
  const store = createMemoryFileStore();
  const counts = { reads: 0, streams: 0, streamedBytes: 0 };
  const counted: FileStore & { names(): string[] } = {
    ...store,
    async read(url) {
      counts.reads++;
      return store.read(url);
    },
    async stream(url, range) {
      counts.streams++;
      const stream = await store.stream(url, range);
      return stream?.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            counts.streamedBytes += chunk.length;
            controller.enqueue(chunk);
          },
        }),
      );
    },
  };
  return { store: counted, counts };
}

/** 装一套，存进这份内容；返回取它的路径 */
async function withFile(data: Uint8Array, mediaType: string) {
  const { store, counts } = countingStore();
  const url = await store.save({ data, mediaType });
  const service = await testService({ fileStore: store });
  const path = `/api/files/${url.slice('luoli-file:'.length)}`;
  const get = (query = '', headers: Record<string, string> = {}, method = 'GET') =>
    service.request(`${path}${query}`, { method, headers });
  return { get, counts, path, url, entries: service.entries };
}

const bytesOf = async (response: Response) => new Uint8Array(await response.arrayBuffer());

describe('取文件：类型、内联还是下载、安全的响应头', () => {
  it('文件存储的每一种类型都取得到：Content-Type 照类型表（文本类带 charset，HTML 是纯文字），图片、视频、音频内联，别的下载', async () => {
    for (const type of fileTypes) {
      const data = bySignature[type.signature];
      const { get } = await withFile(data, type.mediaType);
      const response = await get();
      const label = type.mediaType;

      expect(response.status, label).toBe(200);
      const expectedType =
        type.mediaType === 'text/html'
          ? 'text/plain; charset=utf-8'
          : type.category === 'text'
            ? `${type.mediaType}; charset=utf-8`
            : type.mediaType;
      expect(response.headers.get('content-type'), label).toBe(expectedType);
      const inline = ['image', 'video', 'audio'].includes(type.category);
      expect(response.headers.get('content-disposition'), label).toBe(inline ? null : 'attachment');
      expect(response.headers.get('x-content-type-options'), label).toBe('nosniff');
      expect(response.headers.get('content-security-policy'), label).toBe(
        'sandbox allow-same-origin',
      );
      expect(response.headers.get('accept-ranges'), label).toBe('bytes');
      expect(response.headers.get('cache-control'), label).toBe(
        'private, max-age=31536000, immutable',
      );
      expect(response.headers.get('content-length'), label).toBe(String(data.length));
      expect(await bytesOf(response), label).toEqual(data);
    }
  });

  it('动态贴纸的 .tgs：作为附件给，内容原样，安全的响应头同别的文件', async () => {
    const { get } = await withFile(bySignature.gzip, 'application/x-tgsticker');
    const response = await get();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/x-tgsticker');
    expect(response.headers.get('content-disposition')).toBe('attachment');
    // 不带 Content-Encoding：浏览器不会自己解开，面板拿到的就是存着的字节
    expect(response.headers.get('content-encoding')).toBeNull();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toBe('sandbox allow-same-origin');
    expect(await bytesOf(response)).toEqual(bySignature.gzip);
  });

  it('她写的 HTML：当纯文字给、下载，内容原样', async () => {
    const html = utf8('<!doctype html><script>fetch("/api/settings")</script>');
    const { get } = await withFile(html, 'text/html');
    const response = await get();

    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe('attachment');
    expect(await bytesOf(response)).toEqual(html);
  });

  it('带 download：不管什么类型都下载，文件名整理过（路径、控制字符、引号），写成 ASCII 的退路和 UTF-8 的编码', async () => {
    const { get, entries } = await withFile(png(4, 4, 1), 'image/png');
    const disposition = async (name: string) =>
      (await get(`?download=${encodeURIComponent(name)}`)).headers.get('content-disposition');

    expect(await disposition('方案 v2.png')).toBe(
      `attachment; filename="__ v2.png"; filename*=UTF-8''%E6%96%B9%E6%A1%88%20v2.png`,
    );
    expect(await disposition('cat.png')).toBe(
      `attachment; filename="cat.png"; filename*=UTF-8''cat.png`,
    );
    // 引号去掉
    expect(await disposition('say "hi".png')).toBe(
      `attachment; filename="say hi.png"; filename*=UTF-8''say%20hi.png`,
    );
    // 路径只留最后一段（没有扩展名，补上 png）
    expect(await disposition('../../etc/passwd')).toBe(
      `attachment; filename="passwd.png"; filename*=UTF-8''passwd.png`,
    );
    expect(await disposition('C:\\Users\\a\\b.png')).toBe(
      `attachment; filename="b.png"; filename*=UTF-8''b.png`,
    );
    // 控制字符、改变文字方向的字符去掉
    expect(await disposition('a\u0000b\u001f\r\n\u202ec.png')).toBe(
      `attachment; filename="abc.png"; filename*=UTF-8''abc.png`,
    );
    // RFC 5987 不许裸写的几个符号编码掉；表情在退路里是一个 _
    expect(await disposition("it's (1)*😀.png")).toBe(
      `attachment; filename="it's (1)*_.png"; filename*=UTF-8''it%27s%20%281%29%2A%F0%9F%98%80.png`,
    );
    // 空的、整理完是空的：只有 attachment
    expect(await disposition('')).toBe('attachment');
    expect(await disposition(' ..')).toBe('attachment');
    // 照旧是图片的类型，只是下载
    const response = await get(`?download=${encodeURIComponent('猫.png')}`);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    // 日志每个请求一行，路径不带查询参数：download 的文件名不进日志
    const requests = entries.filter((entry) => entry.msg === 'web.request');
    expect(requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(requests)).not.toContain('download');
    expect(JSON.stringify(requests)).not.toContain(encodeURIComponent('猫'));
  });

  it('不在的文件 404；名字不对 400；路径穿越读不到东西', async () => {
    const { request } = await testService();

    for (const extension of ['png', 'txt', 'mp4', 'pdf']) {
      const missing = await request(`/api/files/${'a'.repeat(64)}.${extension}`);
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: '没有这个文件' });
    }
    for (const name of [
      'abc.png',
      // 扩展名不在类型表里（别名、大写、别的类型）
      `${'a'.repeat(64)}.exe`,
      `${'a'.repeat(64)}.jpeg`,
      `${'a'.repeat(64)}.PNG`,
      `${'a'.repeat(64)}`,
      `${'a'.repeat(64)}.png.exe`,
      `${'A'.repeat(64)}.png`,
      '..%2F..%2Fpackage.json',
      '%2e%2e%2fpackage.json',
      `..%2f${'a'.repeat(64)}.png`,
    ]) {
      const response = await request(`/api/files/${name}`);
      expect(response.status).toBe(400);
    }
    for (const path of ['/api/files/', '/api/files']) {
      const response = await request(path);
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toContain('application/json');
    }
    // 没编码的 ../ 在路由之前就被 URL 规范掉了，到不了文件接口，也读不到仓库里的文件
    const dotted = await request('/api/files/../../package.json');
    expect(await dotted.text()).not.toContain('luolicore');
  });
});

describe('取文件：download 的扩展名对上存着的类型', () => {
  /** 存进这种类型的文件，带 download=name 取，给出存成的名字（filename* 解开）和整个 Content-Disposition */
  async function savedAs(mediaType: string, data: Uint8Array, name: string) {
    const { get } = await withFile(data, mediaType);
    const header = (await get(`?download=${encodeURIComponent(name)}`)).headers.get(
      'content-disposition',
    )!;
    const encoded = /filename\*=UTF-8''(.*)$/.exec(header)?.[1];
    return { name: encoded === undefined ? undefined : decodeURIComponent(encoded), header };
  }
  const pdf = samples['application/pdf'];
  const text = utf8('echo hi\n');

  it('这种类型常见的扩展名留着（不分大小写）；认得的别的扩展名换成标准的；没有、认不得的补上', async () => {
    const cases: Array<[string, Uint8Array, string, string]> = [
      ['image/png', png(2, 2, 3), 'evil.exe', 'evil.png'],
      ['image/png', png(2, 2, 3), 'photo.PNG', 'photo.PNG'],
      ['image/png', png(2, 2, 3), 'photo.jpg', 'photo.png'],
      ['image/png', png(2, 2, 3), 'run.sh', 'run.png'],
      ['image/jpeg', samples['image/jpeg'], 'photo.jpeg', 'photo.jpeg'],
      ['image/jpeg', samples['image/jpeg'], 'photo.jfif', 'photo.jfif'],
      ['application/pdf', pdf, '报告', '报告.pdf'],
      ['application/pdf', pdf, 'report.final', 'report.final.pdf'],
      ['application/pdf', pdf, '笔记.txt', '笔记.pdf'],
      ['video/mp4', samples['video/mp4'], 'clip.m4v', 'clip.m4v'],
      ['video/mp4', samples['video/mp4'], 'clip.html', 'clip.mp4'],
      // 她写的文本文件：代码、脚本存成 text/plain，扩展名留着
      ['text/plain', text, 'deploy.sh', 'deploy.sh'],
      ['text/plain', text, 'main.py', 'main.py'],
      ['text/plain', text, '说明.txt', '说明.txt'],
      ['text/plain', text, 'notes.pdf', 'notes.txt'],
      ['text/html', utf8('<p>x</p>'), 'page.htm', 'page.htm'],
      ['text/html', utf8('<p>x</p>'), 'page.html', 'page.html'],
      ['text/markdown', utf8('# x'), '方案.markdown', '方案.markdown'],
      ['application/json', utf8('{}'), 'data', 'data.json'],
    ];
    for (const [mediaType, data, given, expected] of cases) {
      expect((await savedAs(mediaType, data, given)).name, `${mediaType} ${given}`).toBe(expected);
    }
  });

  it('ASCII 的退路用同一个名字（整理、对上扩展名以后的）', async () => {
    expect((await savedAs('application/pdf', pdf, '报告')).header).toBe(
      `attachment; filename="__.pdf"; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf`,
    );
    expect((await savedAs('image/png', png(2, 2, 4), '../x/evil.exe')).header).toBe(
      `attachment; filename="evil.png"; filename*=UTF-8''evil.png`,
    );
  });
});

describe('取文件：分段读取', () => {
  const data = utf8('0123456789abcdefghij');
  const size = data.length;
  const text = new TextDecoder();

  it('三种写法：206，带 Content-Range、Content-Length、Accept-Ranges；超出末尾的截到末尾', async () => {
    const { get } = await withFile(data, 'text/plain');
    const cases: Array<[string, number, number]> = [
      ['bytes=2-5', 2, 5],
      ['bytes=15-', 15, size - 1],
      ['bytes=-3', size - 3, size - 1],
      ['bytes=0-0', 0, 0],
      ['bytes=18-999999', 18, size - 1],
      ['bytes=-999999', 0, size - 1],
      ['bytes=0-', 0, size - 1],
    ];
    for (const [range, start, end] of cases) {
      const response = await get('', { range });
      expect(response.status, range).toBe(206);
      expect(response.headers.get('content-range'), range).toBe(`bytes ${start}-${end}/${size}`);
      expect(response.headers.get('content-length'), range).toBe(String(end - start + 1));
      expect(response.headers.get('accept-ranges'), range).toBe('bytes');
      expect(response.headers.get('content-type'), range).toBe('text/plain; charset=utf-8');
      expect(response.headers.get('x-content-type-options'), range).toBe('nosniff');
      expect(text.decode(await bytesOf(response)), range).toBe(
        text.decode(data.subarray(start, end + 1)),
      );
    }
  });

  it('范围不成立：416，Content-Range 是 bytes */大小，没有正文', async () => {
    const { get } = await withFile(data, 'text/plain');
    for (const range of [
      `bytes=${size}-`,
      `bytes=${size}-${size + 5}`,
      'bytes=999999-',
      'bytes=-0',
    ]) {
      const response = await get('', { range });
      expect(response.status, range).toBe(416);
      expect(response.headers.get('content-range'), range).toBe(`bytes */${size}`);
      expect(response.headers.get('accept-ranges'), range).toBe('bytes');
      expect(await response.text(), range).toBe('');
    }
  });

  it('几个范围的、写法不对的：照没有 Range 回整个文件（200）', async () => {
    const { get } = await withFile(data, 'text/plain');
    for (const range of [
      'bytes=0-1,3-4',
      'bytes=5-2',
      'bytes=abc',
      'bytes=-',
      'items=0-1',
      'bytes 0-1',
      'bytes=1.5-3',
      'bytes=0-1 x',
    ]) {
      const response = await get('', { range });
      expect(response.status, range).toBe(200);
      expect(response.headers.get('content-range'), range).toBeNull();
      expect(response.headers.get('accept-ranges'), range).toBe('bytes');
      expect(await bytesOf(response), range).toEqual(data);
    }
  });

  it('HEAD：只回响应头（大小、范围），不打开文件', async () => {
    const { get, counts } = await withFile(data, 'text/plain');

    const whole = await get('', {}, 'HEAD');
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-length')).toBe(String(size));
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(whole.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await whole.text()).toBe('');

    const part = await get('', { range: 'bytes=4-7' }, 'HEAD');
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 4-7/${size}`);
    expect(part.headers.get('content-length')).toBe('4');
    expect(await part.text()).toBe('');

    expect(counts).toMatchObject({ reads: 0, streams: 0 });
  });

  it('分段读取只读那一段：不读整个文件，交出去的字节就是那一段；整个文件也是边读边给', async () => {
    const big = utf8('x'.repeat(1024 * 1024));
    const { get, counts } = await withFile(big, 'text/plain');

    const part = await get('', { range: 'bytes=1000-1099' });
    expect((await bytesOf(part)).length).toBe(100);
    expect(counts).toEqual({ reads: 0, streams: 1, streamedBytes: 100 });

    const whole = await get();
    expect((await bytesOf(whole)).length).toBe(big.length);
    expect(counts).toEqual({ reads: 0, streams: 2, streamedBytes: 100 + big.length });
  });

  it('视频：分段读取照样内联，类型照表', async () => {
    const video = samples['video/mp4'];
    const { get } = await withFile(video, 'video/mp4');
    const response = await get('', { range: 'bytes=0-7' });

    expect(response.status).toBe(206);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('content-disposition')).toBeNull();
    expect(await bytesOf(response)).toEqual(video.subarray(0, 8));
  });
});

describe('数据接口和推给面板的消息里发出的文件（ui）', () => {
  type StreamPart =
    Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer P>
      ? P
      : never;
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  };
  const finish = (reason: 'stop' | 'tool-calls'): StreamPart => ({
    type: 'finish',
    finishReason: { unified: reason, raw: undefined },
    usage,
  });

  /**
   * 网页会话里她调 send_file 发 urls（结果的文字的长短由网址定）：面板连着 SSE。经对话接口发一句、读完流，
   * 返回三份工具结果：流里的（tool-output-available）、数据接口的、message 事件里的
   */
  async function sendThroughChat(urls: (origin: string) => string[]) {
    const cat = png(12, 8, 7);
    const site = await serve((request, response) => {
      if (request.url === '/cat.png') {
        response.writeHead(200, { 'content-type': 'image/png' });
        response.end(Buffer.from(cat));
        return;
      }
      response.writeHead(404).end();
    });
    const requester = createRequester({ isBlocked: onlyLoopback });
    onClose(() => requester.close());
    let index = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        const step: StreamPart[] =
          index++ === 0
            ? [
                {
                  type: 'tool-call',
                  toolCallId: 'call-1',
                  toolName: 'send_file',
                  input: JSON.stringify({ urls: urls(site.origin) }),
                },
                finish('tool-calls'),
              ]
            : [
                { type: 'text-start', id: 't' },
                { type: 'text-delta', id: 't', delta: '发好了' },
                { type: 'text-end', id: 't' },
                finish('stop'),
              ];
        return {
          stream: new ReadableStream<StreamPart>({
            start(controller) {
              for (const part of step) controller.enqueue(part);
              controller.close();
            },
          }),
        };
      },
    });
    const fileStore = createMemoryFileStore();
    const service = await testService({ model, fileStore, sendFiles: { requester } });
    cleanups.push(() => service.sessions!.close(0, 300));

    // 面板连着 SSE：记下 message 事件
    const panel = await openPanel(service.request, (cleanup) => cleanups.push(cleanup));

    const response = await service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '把图发我' }),
    });
    const conversationId = response.headers.get('x-conversation-id')!;
    const chunks = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
      .map((line) => JSON.parse(line.slice(6)) as { type: string; output?: unknown });
    const streamed = chunks.find((chunk) => chunk.type === 'tool-output-available')!.output;

    const toolOutput = (parts: readonly unknown[]) =>
      (parts as Array<{ type: string; state?: string; output?: unknown }>).find(
        (part) => part.type === 'tool-send_file' && part.state === 'output-available',
      )?.output;
    const { messages } = (await (
      await service.request(`/api/conversations/${conversationId}/messages`)
    ).json()) as MessagesResponse;
    const assistant = messages.find((message) => toolOutput(message.message.parts))!;
    await service.relay.settled();
    // 带工具结果的 message 事件
    const withOutput = () =>
      panel.of<MessageEvent>('message').find((item) => toolOutput(item.message.message.parts));
    await waitUntil(() => withOutput() !== undefined);
    const event = withOutput()!;
    return {
      cat,
      fileStore,
      request: service.request,
      streamed: streamed as StoredToolContent,
      api: toolOutput(assistant.message.parts) as StoredToolContent,
      tools: assistant.tools,
      event: toolOutput(event.message.message.parts) as StoredToolContent,
    };
  }

  const textOf = (output: StoredToolContent) =>
    output.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');

  it('结果的文字超过 2000 字：数据接口和 message 事件里文字截短，ui 原样留着，和流里那一份一样', async () => {
    const long = 'a'.repeat(2100);
    const t = await sendThroughChat((origin) => [`${origin}/cat.png`, `${origin}/gone?q=${long}`]);

    expect(isStoredToolContent(t.streamed)).toBe(true);
    expect(textOf(t.streamed).length).toBeGreaterThan(2000);
    const ui = t.streamed.ui as SentFilesUi;
    expect(ui.type).toBe('luoli-sent-files');
    expect(ui.failed).toHaveLength(1);
    const file = ui.groups[0]!.files[0]!.file!;
    expect(file).toBe(t.fileStore.names().map((name) => `luoli-file:${name}`)[0]);

    for (const trimmed of [t.api, t.event]) {
      expect(textOf(trimmed)).toBe(textOf(t.streamed).slice(0, 2000));
      expect(trimmed.ui).toEqual(t.streamed.ui);
      expect(trimmed.transient).toEqual(t.streamed.transient);
    }
    expect(Object.values(t.tools)[0]).toMatchObject({
      chars: textOf(t.streamed).length,
      truncated: true,
    });

    // ui 里的地址取得到文件
    const response = await t.request(`/api/files/${file.slice('luoli-file:'.length)}`);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(t.cat);
  });

  it('没超过 2000 字：数据接口和 message 事件里的结果和流里的一模一样', async () => {
    const t = await sendThroughChat((origin) => [`${origin}/cat.png`]);

    expect((t.streamed.ui as SentFilesUi).groups[0]!.files[0]!.file).toMatch(/^luoli-file:/);
    expect(t.api).toEqual(t.streamed);
    expect(t.event).toEqual(t.streamed);
  });
});
