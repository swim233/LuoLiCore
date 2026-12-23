import { zValidator } from '@hono/zod-validator';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { Memory } from '../../core/index.js';
import { invalid } from '../api.js';
import { limitBody } from '../body-limit.js';
import type {
  ErrorResponse,
  MemoriesResponse,
  MemoryClearResponse,
  MemoryContentRequest,
  MemoryDeleteResponse,
  MemoryErrorResponse,
  MemoryMergeStartResponse,
  MemoryResponse,
  MemoryUndoRequest,
  MemoryUndoResponse,
} from '../types.js';
import type { MemoryMerging } from './merge.js';
import { backupDays, countLimit, digestLimits, memoryLimits } from './rules.js';
import type { PanelMemories, PanelProblem } from './service.js';
import type { SharedMemories } from './shared.js';

/** 记忆的接口要用的：面板的操作、合并往事、合并记忆、有没有这个会话、核心服务是不是正在退出 */
export type MemoriesApi = {
  panel: PanelMemories;
  /** 几个会话的记忆合并成一份（ADR-0042，见 sharing-api.ts） */
  sharing: Pick<SharedMemories, 'state' | 'preview' | 'join' | 'undo'>;
  /** 记忆的总开关此刻开没开：关着时不能合并记忆 */
  enabled: () => boolean;
  /**
   * 合并：begin 开始对一个会话合并一次（同定时的那次，不看记忆和定期合并的开关；这个会话已经在合并时为 undefined），
   * target 是合并这个会话的记忆时请求记在谁名下，merging 是这个会话此刻是不是正在合并（列出时带上）。
   * tidy、dropTidy、tidying 是合并记忆以后的整理
   */
  merging: Pick<MemoryMerging, 'begin' | 'target' | 'merging' | 'tidy' | 'dropTidy' | 'tidying'>;
  /** 有没有这个会话（没有时 404 no-conversation；存储对不存在的会话会抛错，所以先查） */
  exists: (conversationId: string) => Promise<boolean>;
  /** 核心服务正在退出：写的那几个回 503 */
  closing: () => boolean;
};

/** 给面板的一条记忆：ownVersion 只有存储撤销合并时用，不给 */
function shown(memory: Memory): Memory {
  const rest = { ...memory };
  delete rest.ownVersion;
  return rest;
}

/** 记忆接口的请求体最多多少字节 */
const maxMemoryBody = 16 * 1024;

/** 写的那几个先过的两层：请求体太大时 413；正在退出时不读请求体，直接 503 */
export const writeGuards = (closing: () => boolean, maxBody = maxMemoryBody) => ({
  tooLarge: limitBody(maxBody, () =>
    Response.json({ error: '请求体太大' } satisfies ErrorResponse, { status: 413 }),
  ),
  writable: (async (c, next) => (closing() ? leaving(c) : next())) as MiddlewareHandler,
});

export const leaving = (c: Context) => c.json<ErrorResponse>({ error: '核心服务正在退出' }, 503);

export const emptyBody = z.object({});

/**
 * 不成的原因换成接口的返回：状态码、代号、一句话（给用户看的字），另带用得上的数。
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
          error: `${problem.shared ? '' : '此会话的'}记忆已达上限（${countLimit(!!problem.shared)} 条）`,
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
export function memoryRoutes({
  panel,
  merging,
  exists,
  closing,
}: Omit<MemoriesApi, 'sharing' | 'enabled'>) {
  const conversation = z.object({ id: z.string().min(1).max(200) });
  const memory = conversation.extend({ ref: z.string().min(1).max(200) });
  const backup = conversation.extend({
    backupId: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  });
  const contentBody = z.object({ content: z.string() }) satisfies z.ZodType<MemoryContentRequest>;
  const undoBody = z.object({
    undo: z.string().min(1).max(200),
  }) satisfies z.ZodType<MemoryUndoRequest>;

  const { tooLarge, writable } = writeGuards(closing);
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
      const { memories, digest, backups, shared, groups } = await panel.read(id);
      return c.json<MemoriesResponse>({
        memories: memories.map(shown),
        ...(digest ? { digest: shown(digest) } : {}),
        ...(shared ? { shared } : {}),
        ...(groups.length > 0 ? { groups } : {}),
        ...(merging.merging(id, shared) ? { merging: true as const } : {}),
        backups: backups.map((item) => ({ ...item, memory: shown(item.memory) })),
        limits: {
          perConversation: countLimit(!!shared),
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
        // 手动合并：开始了就回 202，结果由 merge_start、merge_end 事件推（合并在后台做完，不看这个请求）；这个会话
        // 已经有一次在跑 409 merging
        const { id } = c.req.valid('param');
        const refused = await refuse(c, id);
        if (refused) return refused;
        const { conversationId, shared } = await merging.target(id);
        if (!merging.begin(conversationId, 'panel', shared)) {
          return c.json<MemoryErrorResponse>(
            { code: 'merging', error: '正在合并往事，请稍后' },
            409,
          );
        }
        return c.json<MemoryMergeStartResponse>({ result: 'started' }, 202);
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
        return c.json<MemoryUndoResponse>({ memories: result.memories.map(shown) });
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
        return c.json<MemoryResponse>({ memory: shown(result.memory) });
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
        return c.json<MemoryResponse>({ memory: shown(result.memory) });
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
        return c.json<MemoryDeleteResponse>({
          deleted: shown(result.deleted[0]!),
          undo: result.undo,
        });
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
        const { deleted: removed, undo } = await panel.clear(id);
        const deleted = removed.map(shown);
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
        return c.json<MemoryResponse>({ memory: shown(result.memory) });
      },
    );
}
