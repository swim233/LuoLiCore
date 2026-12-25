/* 文案编辑器：挂在 Vite 开发服务上的三样：/ 是打好的编辑页，/panel 是面板的演示页，/__copy/ 下是接口。 */
import { readFileSync, readdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, relative } from 'node:path';
import type { Plugin } from 'vite';
import type { State } from '../../src/web/dev/copy/api.js';
import type { Checker } from './check.js';
import { Invalid } from './render.js';
import { Conflict } from './store.js';
import type { Store } from './store.js';

/** 编辑页的资源在这个路径下（打包时的 base） */
export const PAGE_BASE = '/__copy/page/';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const BODY_LIMIT = 1 << 20;

/** 回状态码和说明 */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > BODY_LIMIT) throw new Refused(413, '请求内容过长');
    chunks.push(c);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof body === 'object' && body !== null) return body as Record<string, unknown>;
  } catch {
    // 不是 JSON，和不是对象一样处理
  }
  throw new Refused(422, '请求内容无效');
}

export interface Ready {
  store: Store;
  /** 编辑页打包好的目录 */
  page: string;
}

export interface Options {
  ready: Promise<Ready>;
  checker: Checker;
  port: number;
}

export function copyEditor({ ready, checker, port }: Options): Plugin {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const full = async (): Promise<State> => {
    const { store } = await ready;
    return { ...(await store.state()), check: checker.get() };
  };

  /** 打好的文件一次列全，只认列出来的名字 */
  let files: Map<string, string> | undefined;
  const asset = async (name: string) => {
    const { page: dir } = await ready;
    files ??= new Map(
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name))
        .map((f) => [relative(dir, f), f]),
    );
    const file = files.get(name);
    if (!file) throw new Refused(404, '文件不存在');
    return { type: TYPES[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) };
  };

  const api = async (req: IncomingMessage, path: string): Promise<unknown> => {
    if (req.method === 'GET' && path === 'state') return full();
    if (req.method === 'GET' && path === 'check') return checker.get();
    if (req.method !== 'POST' || (path !== 'save' && path !== 'undo'))
      throw new Refused(404, '接口不存在');
    const { origin, 'content-type': type } = req.headers;
    if (!hosts.some((h) => origin === `http://${h}`)) throw new Refused(403, '不接受此来源的请求');
    if (type?.split(';')[0]?.trim() !== 'application/json')
      throw new Refused(403, '只接受 JSON 格式的请求');
    const body = await bodyOf(req);
    const { store } = await ready;
    if (path === 'save') {
      if (typeof body.id !== 'string') throw new Refused(422, '请求内容无效');
      await store.save(body.id, body.rev, body.seen, body.parts);
      return full();
    }
    if (body.all === true) {
      const failed = await store.undoAll();
      return { ...(await full()), failed };
    }
    if (typeof body.key !== 'string') throw new Refused(422, '请求内容无效');
    await store.undo(body.key);
    return full();
  };

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, body: unknown) =>
    send(res, status, 'application/json; charset=utf-8', JSON.stringify(body));

  return {
    name: 'luoli-copy-edit',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          if (!hosts.includes(req.headers.host ?? '')) throw new Refused(403, '不接受此地址的请求');
          const [path = '/', query] = (req.url ?? '/').split('?', 2);
          if (path === '/panel') {
            req.url = `/index.html${query === undefined ? '' : `?${query}`}`;
            return next();
          }
          if (path === '/' || path.startsWith(PAGE_BASE)) {
            const { type, body } = await asset(
              path === '/' ? 'index.html' : decodeURIComponent(path.slice(PAGE_BASE.length)),
            );
            return send(res, 200, type, body);
          }
          if (!path.startsWith('/__copy/')) return next();
          json(res, 200, await api(req, path.slice('/__copy/'.length)));
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          if (e instanceof Refused) return json(res, e.status, { error });
          if (e instanceof Conflict) return json(res, 409, { error });
          if (e instanceof Invalid) return json(res, 422, { error });
          console.error(e);
          json(res, 500, { error });
        }
      });
    },
  };
}
