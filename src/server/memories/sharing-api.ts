import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { invalid } from '../api.js';
import type {
  MemorySharingErrorCode,
  MemorySharingErrorResponse,
  MemorySharingJoinRequest,
  MemorySharingPreview,
  MemorySharingResponse,
  MemorySharingUndoRequest,
} from '../types.js';
import type { RouteParts } from '../route-declaration.js';
import type { MemoriesApi } from './api.js';
import { leaving, writeGuards } from '../api-guards.js';
import { backupDays } from './rules.js';

const errors: Record<MemorySharingErrorCode, string> = {
  'memory-off': '记忆功能已关闭，无法合并记忆',
  joined: '没有需要合并的记忆',
  none: '没有可撤销的记忆合并',
  changed: '记忆合并的状态已变化，请重新确认',
  expired: `合并已满 ${backupDays} 天，无法撤销`,
};

// 用户核对过什么都要写明，缺了是 400
const joinBody = z.object({
  owner: z.string().nullable(),
}) satisfies z.ZodType<MemorySharingJoinRequest>;
const undoBody = z.object({ id: z.number().int() }) satisfies z.ZodType<MemorySharingUndoRequest>;

/**
 * 几个会话的记忆合并成一份的接口（挂在 /api 下，要登录，ADR-0042），路径和类型见 types.ts 的 MemorySharingResponse 一节。
 * 总开关关着时不能合并，看状态、撤销照常。合并、撤销出错时什么都没变，照别的接口回 500。合并以后马上在后台整理一次，不等它
 * 做完
 */
export function memorySharingRoutes(
  memories: () => Pick<MemoriesApi, 'shared' | 'merging'>,
  { settings, closing }: Pick<RouteParts, 'settings' | 'closing'>,
) {
  const enabled = () => settings.values().LUOLI_MEMORY;
  const { tooLarge, writable } = writeGuards(closing);
  const fail = (c: Context, code: MemorySharingErrorCode) =>
    c.json<MemorySharingErrorResponse>({ code, error: errors[code] }, 409);
  const state = async (c: Context) => {
    const { shared, merging } = memories();
    const now = await shared.state();
    return c.json<MemorySharingResponse>({
      ...now,
      ...(enabled() ? {} : { blocked: 'memory-off' }),
      ...(merging.tidying() ? { tidying: true } : {}),
    });
  };

  return new Hono()
    .get('/memory-sharing', state)
    .get('/memory-sharing/preview', async (c) => {
      if (!enabled()) return fail(c, 'memory-off');
      const preview = await memories().shared.preview();
      return preview ? c.json<MemorySharingPreview>(preview) : fail(c, 'joined');
    })
    .post(
      '/memory-sharing/join',
      tooLarge,
      writable,
      zValidator('json', joinBody, invalid),
      async (c) => {
        if (closing()) return leaving(c);
        if (!enabled()) return fail(c, 'memory-off');
        const { shared, merging } = memories();
        const result = await shared.join(c.req.valid('json'));
        if (!result.ok) return fail(c, result.reason);
        merging.dropTidy();
        // 等到开始请求，回的状态里就带着「正在整理」
        await merging.tidy().started;
        return state(c);
      },
    )
    .post(
      '/memory-sharing/undo',
      tooLarge,
      writable,
      zValidator('json', undoBody, invalid),
      async (c) => {
        if (closing()) return leaving(c);
        const { shared, merging } = memories();
        const result = await shared.undo(c.req.valid('json').id);
        if (!result.ok) return fail(c, result.reason);
        merging.dropTidy();
        return state(c);
      },
    );
}
