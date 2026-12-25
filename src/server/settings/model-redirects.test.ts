import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type RequestListener } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createConversation,
  createFileUploads,
  createMemoryFileStore,
  createMemoryStorage,
  createModel,
  createSecrets,
  modelFetch,
  openRequestLog,
} from '../../core/index.js';
import { testPrompts } from '../../core/test-prompts.js';
import { fixedSettings, logsOf, readAll, recordingLogger } from '../../core/test-kit.js';
import { openRequestLogging } from '../../shared/request-log.js';
import { createConnectionTest } from './connection.js';
import { createModelList } from './model-list.js';

// 发给模型来源的四种请求遇到重定向：同一主机才跟，key 和附加请求头不发到别处。真的本地 HTTP、HTTPS 服务，fetch 都用默认的

const apiKey = 'sk-key-a-0123456789';
const team = 'team-a1b2c3d4e5f6';
const headers = { 'X-Demo-Team': team };

// 仅供测试的自签证书（localhost、127.0.0.1），测试期间加进默认信任的证书里
const pem = (kind: 'cert' | 'key') =>
  readFileSync(new URL(`../../telegram/test-tls-localhost.${kind}.pem`, import.meta.url), 'utf8');
const trusted = getCACertificates('default');
beforeAll(() => setDefaultCACertificates([...trusted, pem('cert')]));
afterAll(() => setDefaultCACertificates(trusted));

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Seen = {
  secure: boolean;
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
};

/** 一个端口上同时收 HTTP 和 HTTPS（看第一个字节）的服务；answer 给出重定向去哪里，不给时照常回答 */
async function gateway(
  redirect: (request: Seen, origins: { http: string; https: string }) => Redirect | undefined,
) {
  const seen: Seen[] = [];
  const listener =
    (secure: boolean): RequestListener =>
    async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const { method = '', url: path = '' } = request;
      const call = {
        secure,
        method,
        path,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('latin1'),
      };
      seen.push(call);
      const to = redirect(call, origins);
      if (to) {
        response.writeHead(
          to.status ?? 307,
          to.location === undefined ? {} : { location: to.location },
        );
        return response.end('<html>moved</html>');
      }
      if (path.includes('/chat/')) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        return response.end(
          [
            { choices: [{ index: 0, delta: { content: '好' } }] },
            { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
          ]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join('') + 'data: [DONE]\n\n',
        );
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: 'file-1', data: [{ id: 'model-a' }] }));
    };
  const plain = createServer(listener(false));
  const secure = createSecureServer({ cert: pem('cert'), key: pem('key') }, listener(true));
  const sockets: Socket[] = [];
  const front = createTcpServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => {});
    socket.once('data', (first) => {
      socket.pause();
      socket.unshift(first);
      (first[0] === 0x16 ? secure : plain).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  });
  await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve));
  const { port } = front.address() as AddressInfo;
  const origins = { http: `http://127.0.0.1:${port}`, https: `https://127.0.0.1:${port}` };
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => front.close(resolve));
  });
  return { ...origins, port, seen };
}

type Redirect = { status?: number; location?: string };

/** 四种请求各发一次；成功时是 ok，失败时是写出来的那一句（上传图片是日志里的状态码） */
const kinds = {
  async 回复(baseURL: string) {
    const { logger, entries } = recordingLogger();
    const dir = mkdtempSync(join(tmpdir(), 'luoli-redirect-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'requests.db');
    const fileStore = createMemoryFileStore();
    const logging = openRequestLogging({
      path,
      state: { enabled: true, retentionDays: 0 },
      fileStore,
      logger,
      secrets: createSecrets([apiKey]),
    });
    const conversation = createConversation({
      settings: fixedSettings({
        model: createModel({ baseURL, apiKey, modelId: 'm', headers, fetch: logging.fetch }),
      }),
      prompts: testPrompts('你是测试助手'),
      logger,
      conversationId: 'c1',
    });
    await conversation.append({ author: { id: 'u-alice', name: 'Alice' }, text: '在吗' });
    const chunks = await readAll(conversation.reply());
    await logging.close();
    // 跟着重定向走的仍只记一条；没有跟的不重试
    const reader = openRequestLog({ path, fileStore, readOnly: true });
    const records = await reader.list();
    reader.close();
    expect(records).toHaveLength(1);
    expect(logsOf(entries, 'model.attempt')).toHaveLength(1);
    const failed = chunks.find((chunk) => chunk.type === 'error');
    expect(records[0]!.outcome).toBe(failed ? 'failed' : 'completed');
    return failed ? failed.errorText : 'ok';
  },
  async 测试连接(baseURL: string) {
    const test = createConnectionTest({ secrets: createSecrets([]), createModel });
    const { signal } = new AbortController();
    const result = await test({ baseURL, apiKey, modelId: 'm', headers, signal });
    return result.ok ? 'ok' : result.error;
  },
  async 上传图片(baseURL: string) {
    const { logger, entries } = recordingLogger();
    const storage = createMemoryStorage();
    const uploads = createFileUploads({ storage, baseURL, apiKey, headers, days: 7, logger });
    const image = { hash: 'a'.repeat(64), data: Buffer.from('png'), mediaType: 'image/png' };
    const id = await uploads.idOf(image);
    if (id !== undefined) return 'ok';
    return `请求失败（${String(logsOf(entries, 'files.upload_failed')[0]?.fields.status)}）`;
  },
  async 获取模型列表(baseURL: string) {
    const list = createModelList({ secrets: createSecrets([]) });
    const { response } = await list({
      endpoint: { baseURL, apiKey, headers: `X-Demo-Team: ${team}`, sessionHeader: false },
      signal: new AbortController().signal,
    });
    return response.result === 'failed' ? response.error : response.result;
  },
};

const moved = '/moved';
/** 只有原来的地址重定向，转到 to 下面的同一个路径 */
const movedTo = (to: string, status?: number) => (request: Seen) =>
  request.path.startsWith(moved) ? undefined : { location: `${to}${moved}${request.path}`, status };

describe.each(Object.entries(kinds))('%s', (kind, send) => {
  /** 跟过去的那一次和原来的一样：方法、key、附加请求头、内容 */
  const expectSame = ([first, second]: Seen[]) => {
    expect(second).toMatchObject({ method: first!.method, path: `${moved}${first!.path}` });
    for (const { headers: sent } of [first!, second!]) {
      expect(sent).toMatchObject({
        authorization: `Bearer ${apiKey}`,
        'x-demo-team': team,
        'user-agent': 'LuoLiCore/1.0',
      });
    }
    // 上传图片的分隔符每次现编，内容去掉它再比
    const contentOf = ({ headers: sent, body }: Seen) =>
      body.replaceAll(/boundary=(.+)$/.exec(sent['content-type'] ?? '')?.[1] ?? '\0', '');
    expect(contentOf(second!)).toBe(contentOf(first!));
    expect(first!.method).toBe(kind === '获取模型列表' ? 'GET' : 'POST');
  };

  it('同一主机：跟过去', async () => {
    const server = await gateway(movedTo(''));

    expect(await send(`${server.http}/v1`)).toBe('ok');
    expect(server.seen.map(({ secure }) => secure)).toEqual([false, false]);
    expectSame(server.seen);
  });

  it('http 转同一主机的 https：跟过去，带着 key 和附加请求头', async () => {
    const server = await gateway((request, { https }) => movedTo(https)(request));

    expect(await send(`${server.http}/v1`)).toBe('ok');
    expect(server.seen.map(({ secure }) => secure)).toEqual([false, true]);
    expectSame(server.seen);
  });

  it.each<[string, from: 'http' | 'https', to: (port: number, other: string) => string]>([
    ['https 转 http', 'https', (port) => `http://127.0.0.1:${port}`],
    ['换主机', 'http', (port) => `http://localhost:${port}`],
    ['换端口', 'http', (_port, other) => other],
    ['换端口，同时从 http 转 https', 'http', (_port, other) => other.replace('http:', 'https:')],
  ])('%s：不跟，那边一个请求都没收到', async (_name, from, to) => {
    const other = await gateway(() => undefined);
    const server = await gateway((request, { http }) =>
      movedTo(to(Number(new URL(http).port), other.http))(request),
    );

    expect(await send(`${server[from]}/v1`)).toBe('请求失败（307）');
    expect(server.seen).toHaveLength(1);
    expect(other.seen).toEqual([]);
  });
});

describe('modelFetch：别的照 fetch', () => {
  const post = {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: '{"a":1}',
  };

  it.each([301, 302, 303, 307, 308])('%i：该不该变成 GET、带不带内容', async (status) => {
    const run = async (send: typeof fetch) => {
      const server = await gateway(movedTo('', status));
      const response = await send(`${server.http}/v1`, post);
      expect(response.status).toBe(200);
      const { method, path, headers: sent, body } = server.seen[1]!;
      return { method, path, body, headers: { ...sent, host: '' } };
    };

    expect(await run(modelFetch)).toEqual(await run(fetch));
  });

  it('最多跟 20 次，之后交出最后那个重定向', async () => {
    const server = await gateway(({ path }) => ({ location: `${path}x` }));
    expect((await modelFetch(`${server.http}/`)).status).toBe(307);
    expect(server.seen).toHaveLength(21);
    await expect(fetch(`${server.http}/`)).rejects.toThrow('fetch failed');
    expect(server.seen).toHaveLength(42);
  });

  it('每一次都和上一个地址比：转到 https 以后不再退回 http，相对的地址照现在的算', async () => {
    const server = await gateway(({ path }, { http, https }) => {
      if (path === '/a') return { location: `${https}/b/c` };
      if (path === '/b/c') return { location: 'd' };
      return { location: `${http}/stolen` };
    });

    expect((await modelFetch(`${server.http}/a`)).status).toBe(307);
    expect(server.seen.map(({ secure, path }) => [secure, path])).toEqual([
      [false, '/a'],
      [true, '/b/c'],
      [true, '/b/d'],
    ]);
  });

  it('不知道去哪里的：没写、写的不是地址，照原样交出', async () => {
    for (const location of [undefined, 'http://[']) {
      const server = await gateway(() => ({ status: 302, location }));
      expect((await modelFetch(`${server.http}/`)).status).toBe(302);
      expect(server.seen).toHaveLength(1);
    }
  });

  it('跟过去以后仍能中止', async () => {
    const controller = new AbortController();
    const server = await gateway((request) => {
      if (request.path.startsWith(moved)) controller.abort();
      return movedTo('')(request);
    });
    await expect(modelFetch(`${server.http}/`, { signal: controller.signal })).rejects.toThrow(
      'aborted',
    );
    expect(server.seen).toHaveLength(2);
  });

  it.each([
    ['http://gateway.test', 'https://gateway.test', true],
    ['http://gateway.test:80', 'https://gateway.test:443', true],
    ['http://gateway.test', 'https://GATEWAY.test', true],
    ['http://gateway.test', 'https://user:pass@gateway.test', true],
    ['http://gateway.test', 'https://gateway.test:8443', false],
    ['http://gateway.test:8080', 'https://gateway.test', false],
    ['https://gateway.test', 'http://gateway.test', false],
    ['http://gateway.test', 'https://api.gateway.test', false],
    ['http://gateway.test', 'ftp://gateway.test', false],
  ])('默认端口：%s 转 %s', async (from, to, followed) => {
    // 占不了 80、443：发请求时换成本地的服务
    const server = await gateway(movedTo(to));
    const asked: string[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
      const url = new URL(input);
      asked.push(url.origin);
      // 带着这些的地址 fetch 不收
      expect(url.username + url.password).toBe('');
      return real(`${url.protocol === 'https:' ? server.https : server.http}${url.pathname}`, init);
    });

    expect((await modelFetch(`${from}/v1`, post)).status).toBe(followed ? 200 : 307);
    expect(asked).toEqual([from, ...(followed ? [to] : [])].map((url) => new URL(url).origin));
  });
});
