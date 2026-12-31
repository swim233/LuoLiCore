import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { invalid } from '../api.js';
import type { RouteParts } from '../route-declaration.js';
import type { CancelTaskResponse, ErrorResponse } from '../types.js';
import type { TaskService } from './service.js';

/**
 * 任务的接口（挂在 /api 下，经过访问控制）：
 * - POST /tasks/:id/cancel  {} → CancelTaskResponse（取消后的那一行；task 事件由存储的通知推）
 * 没有这个任务 404，已经结束的 409，id 不是数字 400，都是 ErrorResponse
 */
export function taskRoutes(
  tasks: () => Pick<TaskService, 'cancel'>,
  { views }: Pick<RouteParts, 'views'>,
) {
  const taskId = z.object({ id: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
  return new Hono().post('/tasks/:id/cancel', zValidator('param', taskId, invalid), async (c) => {
    const result = await tasks().cancel(c.req.valid('param').id);
    if (!result.ok) {
      return result.reason === 'missing'
        ? c.json<ErrorResponse>({ error: '没有这个任务' }, 404)
        : c.json<ErrorResponse>({ error: '任务已经结束了' }, 409);
    }
    const row = await views.task(result.task.id);
    return row
      ? c.json<CancelTaskResponse>(row)
      : c.json<ErrorResponse>({ error: '没有这个任务' }, 404);
  });
}
