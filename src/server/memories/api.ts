import { zValidator } from '@hono/zod-validator';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { invalid } from '../api.js';
import { limitBody } from '../body-limit.js';
import type {
  ErrorResponse,
  MemoriesResponse,
  MemoryClearResponse,
  MemoryContentRequest,
  MemoryDeleteResponse,
  MemoryErrorResponse,
  MemoryMergeResponse,
  MemoryResponse,
  MemoryUndoRequest,
  MemoryUndoResponse,
} from '../types.js';
import type { MergeRun } from './merge.js';
import { backupDays, digestLimits, memoryLimits } from './rules.js';
import type { PanelMemories, PanelProblem } from './service.js';

/** 记忆的接口要用的：面板的操作、立即合并、有没有这个会话、核心服务是不是正在退出 */
export type MemoriesApi = {
  panel: PanelMemories;
  /** 对一个会话合并一次（同定时的那次，不看记忆和定期合并的开关），等它做完 */
  merge: (conversationId: string) => Promise<MergeRun>;
  /** 有没有这个会话（没有时 404 no-conversation；存储对不存在的会话会抛错，所以先查） */
  exists: (conversationId: string) => Promise<boolean>;
  /** 核心服务正在退出：写的那几个回 503 */
  closing: () => boolean;
};

/** 记忆接口的请求体最多多少字节 */
export const maxMemoryBody = 16 * 1024;

/**
 * 不成的原因换成接口的返回：状态码、代号、一句话（给用户看的字，第 7 步连同面板的字一起审），另带用得上的数。
 * 数字取自 rules.ts。action 是哪个操作：ref-taken 的那句话撤销时写「无法撤销」，恢复留底时写「无法恢复」
 */
function problemResponse(
  problem: PanelProblem,
  action: 'edit' | 'undo' | 'restore',
): {
  status: ContentfulStatusCode;
  body: MemoryErrorResponse;
} {
  switch (problem.code) {
    case 'empty':
      return { status: 400, body: { code: 'empty', error: '记忆内容不能为空' } };
    case 'too-long':
      return {
        status: 400,
        body: {
          code: 'too-long',
          error: `记忆内容超过 ${problem.limit} 字（当前 ${problem.chars} 字）`,
          chars: problem.chars,
        },
      };
    case 'full':
      return {
        status: 409,
        body: {
          code: 'full',
          error: `此会话的记忆已达上限（${memoryLimits.perConversation} 条）`,
        },
      };
    case 'duplicate':
      return {
        status: 409,
        body: { code: 'duplicate', error: '已有内容相同的记忆', ref: problem.ref },
      };
    case 'missing':
      return { status: 404, body: { code: 'missing', error: '此记忆已不存在' } };
    case 'undo-expired':
      return { status: 409, body: { code: 'undo-expired', error: '已无法撤销' } };
    case 'ref-taken':
      return {
        status: 409,
        body: {
          code: 'ref-taken',
          error: action === 'undo' ? '编号已被占用，无法撤销' : '编号已被占用，无法恢复',
        },
      };
    case 'backup-missing':
      return { status: 404, body: { code: 'backup-missing', error: '此改动记录已不存在' } };
    case 'memory-missing':
      return {
        status: 409,
        body: { code: 'memory-missing', error: '此记忆已被删除，无法恢复' },
      };
    case 'reply-limit':
      // 面板的操作不受一次回复的上限管，不会走到这里
      throw new Error('面板的操作不应受一次回复的上限限制');
    case 'date-mismatch':
      // 面板的操作不核对日期和星期，不会走到这里
      throw new Error('面板的操作不应核对日期和星期');
  }
}

/**
 * 记忆的接口（挂在 /api 下，经过访问控制，ADR-0019），路径和类型见 types.ts 的 MemoriesResponse 一节。
 * 写的那几个先看请求体大小（413）、正在退出（503），再看参数和请求体（400）、有没有这个会话（404）。
 * 记忆的开关关着时照常用。日志照别的接口（每个请求一行，不记请求体）；清空、放回、恢复的日志由记忆的服务记
 */
export function memoryRoutes({ panel, merge, exists, closing }: MemoriesApi) {
  const conversation = z.object({ id: z.string().min(1).max(200) });
  const memory = conversation.extend({ ref: z.string().min(1).max(200) });
  const backup = conversation.extend({
    backupId: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  });
  const contentBody = z.object({ content: z.string() }) satisfies z.ZodType<MemoryContentRequest>;
  const emptyBody = z.object({});
  const undoBody = z.object({
    undo: z.string().min(1).max(200),
  }) satisfies z.ZodType<MemoryUndoRequest>;

  const tooLarge = limitBody(maxMemoryBody, () =>
    Response.json({ error: '请求体太大' } satisfies ErrorResponse, { status: 413 }),
  );
  const leaving = (c: Context) => c.json<ErrorResponse>({ error: '核心服务正在退出' }, 503);
  /** 写的那几个：正在退出时不读请求体，直接 503 */
  const writable: MiddlewareHandler = async (c, next) => {
    if (closing()) return leaving(c);
    return next();
  };
  const fail = (
    c: Context,
    problem: PanelProblem,
    action: 'edit' | 'undo' | 'restore' = 'edit',
  ) => {
    const { status, body } = problemResponse(problem, action);
    return c.json<MemoryErrorResponse>(body, status);
  };
  const noConversation = (c: Context) =>
    c.json<MemoryErrorResponse>({ code: 'no-conversation', error: '没有这个会话' }, 404);
  /**
   * 写之前：读请求体期间开始退出了的 503；没有这个会话的 404 no-conversation。都过了时为 undefined
   */
  const refuse = async (c: Context, conversationId: string) => {
    if (closing()) return leaving(c);
    if (!(await exists(conversationId))) return noConversation(c);
    return undefined;
  };

  return new Hono()
    .get('/conversations/:id/memories', zValidator('param', conversation, invalid), async (c) => {
      const { id } = c.req.valid('param');
      if (!(await exists(id))) return noConversation(c);
      const { memories, digest, backups } = await panel.read(id);
      return c.json<MemoriesResponse>({
        memories,
        ...(digest ? { digest } : {}),
        backups,
        limits: {
          perConversation: memoryLimits.perConversation,
          maxChars: memoryLimits.maxChars,
          digestMaxChars: digestLimits.maxChars,
          backupDays,
        },
      });
    })
    .post(
      '/conversations/:id/memories/merge',
      tooLarge,
      writable,
      zValidator('param', conversation, invalid),
      zValidator('json', emptyBody, invalid),
      async (c) => {
        // 立即合并：等合并做完再回。合并了、不用合并 200；这个会话已经有一次在跑 409 merging；失败（含冲突）500
        // merge-failed，详情只进日志
        const { id } = c.req.valid('param');
        const refused = await refuse(c, id);
        if (refused) return refused;
        const result = await merge(id);
        switch (result.kind) {
          case 'merged':
            return c.json<MemoryMergeResponse>({
              result: 'merged',
              digest: result.digest,
              updated: result.updated,
              deleted: result.deleted,
            });
          case 'nothing':
            return c.json<MemoryMergeResponse>({ result: 'nothing', reason: result.reason });
          case 'busy':
            return c.json<MemoryErrorResponse>({ code: 'merging', error: '正在合并，请稍后' }, 409);
          case 'failed':
            return c.json<MemoryErrorResponse>({ code: 'merge-failed', error: '合并失败' }, 500);
        }
      },
    )
    .post(
      '/conversations/:id/memories/undo',
      tooLarge,
      writable,
      zValidator('param', conversation, invalid),
      zValidator('json', undoBody, invalid),
      async (c) => {
        const { id } = c.req.valid('param');
        const refused = await refuse(c, id);
        if (refused) return refused;
        const result = await panel.undo(id, c.req.valid('json').undo);
        if (!result.ok) return fail(c, result.problem, 'undo');
        return c.json<MemoryUndoResponse>({ memories: result.memories });
      },
    )
    .post(
      '/conversations/:id/memories',
      tooLarge,
      writable,
      zValidator('param', conversation, invalid),
      zValidator('json', contentBody, invalid),
      async (c) => {
        const { id } = c.req.valid('param');
        const refused = await refuse(c, id);
        if (refused) return refused;
        const result = await panel.add(id, c.req.valid('json').content);
        if (!result.ok) return fail(c, result.problem);
        return c.json<MemoryResponse>({ memory: result.memory });
      },
    )
    .put(
      '/conversations/:id/memories/:ref',
      tooLarge,
      writable,
      zValidator('param', memory, invalid),
      zValidator('json', contentBody, invalid),
      async (c) => {
        const { id, ref } = c.req.valid('param');
        const refused = await refuse(c, id);
        if (refused) return refused;
        const result = await panel.update(id, ref, c.req.valid('json').content);
        if (!result.ok) return fail(c, result.problem);
        return c.json<MemoryResponse>({ memory: result.memory });
      },
    )
    .delete(
      '/conversations/:id/memories/:ref',
      tooLarge,
      writable,
      zValidator('param', memory, invalid),
      zValidator('json', emptyBody, invalid),
      async (c) => {
        const { id, ref } = c.req.valid('param');
        const refused = await refuse(c, id);
        if (refused) return refused;
        const result = await panel.delete(id, [ref]);
        if (!result.ok) return fail(c, result.problem);
        return c.json<MemoryDeleteResponse>({ deleted: result.deleted[0]!, undo: result.undo });
      },
    )
    .delete(
      '/conversations/:id/memories',
      tooLarge,
      writable,
      zValidator('param', conversation, invalid),
      zValidator('json', emptyBody, invalid),
      async (c) => {
        const { id } = c.req.valid('param');
        const refused = await refuse(c, id);
        if (refused) return refused;
        const { deleted, undo } = await panel.clear(id);
        return c.json<MemoryClearResponse>(undo === undefined ? { deleted } : { deleted, undo });
      },
    )
    .post(
      '/conversations/:id/memory-backups/:backupId/restore',
      tooLarge,
      writable,
      zValidator('param', backup, invalid),
      zValidator('json', emptyBody, invalid),
      async (c) => {
        const { id, backupId } = c.req.valid('param');
        const refused = await refuse(c, id);
        if (refused) return refused;
        const result = await panel.restore(id, backupId);
        if (!result.ok) return fail(c, result.problem, 'restore');
        return c.json<MemoryResponse>({ memory: result.memory });
      },
    );
}
