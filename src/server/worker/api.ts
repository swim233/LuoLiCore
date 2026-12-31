import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { invalid } from '../api.js';
import type { ErrorResponse, WorkerDetail, WorkerRow } from '../types.js';
import type { Workers } from './service.js';

/**
 * worker 的接口（挂在 /api 下，经过访问控制），见 types.ts 的 WorkerDetail：
 * - GET  /workers/:ref           WorkerDetail
 * - POST /workers/:ref/stop  {} → WorkerRow（中止以后的那一行，同时推 worker 事件）
 * 编号的认法同工具里的（见核心的 parseRef）；认不出、没有的 404，中止时已经结束的 409，都是 ErrorResponse
 */
export function workerRoutes(workers: () => { panel: Pick<Workers['panel'], 'detail' | 'stop'> }) {
  const workerRef = z.object({ ref: z.string().min(1).max(100) });
  const missing = (c: Context) => c.json<ErrorResponse>({ error: '未找到此 worker' }, 404);
  return new Hono()
    .get('/workers/:ref', zValidator('param', workerRef, invalid), (c) => {
      const detail = workers().panel.detail(c.req.valid('param').ref);
      return detail ? c.json<WorkerDetail>(detail) : missing(c);
    })
    .post('/workers/:ref/stop', zValidator('param', workerRef, invalid), (c) => {
      const result = workers().panel.stop(c.req.valid('param').ref);
      if (result.ok) return c.json<WorkerRow>(result.row);
      return result.reason === 'missing'
        ? missing(c)
        : c.json<ErrorResponse>({ error: '此 worker 已结束' }, 409);
    });
}
