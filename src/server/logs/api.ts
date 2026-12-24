import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { invalid } from '../api.js';
import type { LogsQuery, LogsResponse, LogsSearchMax } from '../types.js';
import { readLogs, type LogSource } from './read.js';

/** 读日志的接口（挂在 /api 下，要登录）：GET /logs，参数和返回见 types.ts 的 LogsQuery、LogsResponse */
export function logRoutes(source: LogSource) {
  // 15 位以内的整数，都在安全整数的范围里
  const position = z
    .string()
    .regex(/^\d{1,15}$/, '须为不小于 0 的整数')
    .transform(Number);
  const id = z.string().min(1).max(200);
  const searchMax: LogsSearchMax = 200;
  const query = z
    .object({
      before: position.optional(),
      after: position.optional(),
      until: z
        .string()
        .refine((text) => !Number.isNaN(Date.parse(text)), '须为能解析的时刻')
        .optional(),
      level: z.enum(['warn', 'error']).optional(),
      conversationId: id.optional(),
      replyId: id.optional(),
      q: z.string().max(searchMax).optional(),
      routine: z
        .enum(['true', 'false'])
        .transform((value) => value === 'true')
        .optional(),
    })
    .refine(
      ({ before, after }) => before === undefined || after === undefined,
      'before 和 after 仅能填写一个',
    ) satisfies z.ZodType<LogsQuery>;

  return new Hono().get('/logs', zValidator('query', query, invalid), async (c) =>
    c.json<LogsResponse>(await readLogs(source, c.req.valid('query')), 200, {
      'Cache-Control': 'no-store',
    }),
  );
}
