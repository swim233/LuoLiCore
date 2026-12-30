import type { Context, MiddlewareHandler } from 'hono';
import { limitBody } from './body-limit.js';
import type { ErrorResponse } from './types.js';

// 记忆、合并记忆、位置几组接口里写的那几个共用的检查

/** 记忆接口的请求体最多多少字节 */
const maxMemoryBody = 16 * 1024;

/** 写的那几个先过的两层：请求体太大时 413；正在退出时不读请求体，直接 503 */
export const writeGuards = (closing: () => boolean, maxBody = maxMemoryBody) => ({
  tooLarge: limitBody(maxBody, () =>
    Response.json({ error: '请求体过大' } satisfies ErrorResponse, { status: 413 }),
  ),
  writable: (async (c, next) => (closing() ? leaving(c) : next())) as MiddlewareHandler,
});

export const leaving = (c: Context) => c.json<ErrorResponse>({ error: '核心服务正在退出' }, 503);
