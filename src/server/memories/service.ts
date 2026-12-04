import {
  formatRef,
  parseRef,
  type Logger,
  type Memory,
  type MemoryActor,
  type Storage,
} from '../../core/index.js';
import { keepsBackup, memoryLimits } from './rules.js';

// 记忆的服务（ADR-0019）：记忆的规矩都在这里，洛璃的三个工具和面板的接口都经过它。它在核心的存储上面
// 做这些：一个会话的操作排成一串；整理内容（首尾空白、中间的空白压成一个空格）、查长度；每个会话的条数
// 上限；内容相同的不重复记；认编号（带不带 `#`、大小写都认）；洛璃更新、删除时留底，面板的不留；
// 洛璃一次回复里改动的条数上限（面板不受限）。文件和目录不叫 memory：core 的 storage/memory.ts 是测试用的
// 内存存储

/**
 * 一次改动不成的原因（工具、面板各自换成自己的说法）：
 * - empty：整理以后内容是空的；too-long：整理以后超过上限，chars 是整理以后的码点数；
 * - full：这个会话的记忆已经满了（新增时）；
 * - duplicate：已有内容相同的记忆（更新时是别的一条），ref 是它的编号（不带 `#`）；
 * - missing：这个会话没有这几条（认不出的编号也算），refs 是显示用的写法：认得出的是 `#` 加小写，
 *   认不出的是原来填的字（截到 20 个字符），按给的先后、不重复；
 * - reply-limit：这次改动会让这次回复改动的条数超过上限（只有洛璃的改动有）
 */
export type MemoryProblem =
  | { code: 'empty' }
  | { code: 'too-long'; chars: number }
  | { code: 'full' }
  | { code: 'duplicate'; ref: string }
  | { code: 'missing'; refs: string[] }
  | { code: 'reply-limit' };

export type MemoryOutcome<T> = ({ ok: true } & T) | { ok: false; problem: MemoryProblem };

/**
 * 改动一个会话的记忆。编号是别人填的字，照 parseRef 认，认不出的当作没有这一条。
 * 不成时什么都不改，结果里是原因；存储出错时抛出
 */
export type MemoryEditor = {
  /** 新增一条 */
  add(conversationId: string, content: string): Promise<MemoryOutcome<{ memory: Memory }>>;
  /** 更新一条：整条替换。和自己原来的内容相同不算错，照常更新（改动的时间跟着变、算一次改动） */
  update(
    conversationId: string,
    ref: string,
    content: string,
  ): Promise<MemoryOutcome<{ memory: Memory }>>;
  /** 删除几条（重复的编号算一个），全有或全无；deleted 按记忆的先后 */
  delete(
    conversationId: string,
    refs: readonly string[],
  ): Promise<MemoryOutcome<{ deleted: Memory[] }>>;
};

export type MemoryService = {
  /**
   * 洛璃在一次回复里的改动（工具用）：更新、删除留底；这次回复里成功改动的条数（新增、更新各算 1，
   * 删除几条算几条）合计不能超过上限，会超的那一次整个不做。replyId 认是哪一次回复。
   * signal 是这次工具调用的中止信号：排队期间已经中止的不再做（抛出中止的原因）
   */
  assistant(reply: { replyId: string; signal?: AbortSignal }): MemoryEditor;
  /** 面板的改动：不留底，不受一次回复的上限管 */
  readonly panel: MemoryEditor;
};

/**
 * 整理时从内容里去掉的零宽字符：零宽空格、词连接符、零宽不换行空格（BOM），纯粹看不见、没有意义。
 * 零宽不连字、零宽连字（U+200C、U+200D）有用（拼表情 👨‍👩‍👧、波斯文和印度系文字里都用），留在内容里
 */
const invisible = /\u200B|\u2060|\uFEFF/g;

/**
 * 零宽连字、零宽不连字：判断内容是不是空的时不算数（只有它们和空白的内容存进去也是一条看不见的记忆）。
 * 写成几选一而不是字符类：字符类里的零宽连字会被当成把前后字符连起来（no-misleading-character-class）
 */
const joiners = /\u200C|\u200D/g;

/**
 * 整理内容：去掉看不见的零宽字符（见 invisible），中间的换行等空白压成一个空格，去掉首尾空白；
 * 再查是不是空的（零宽连字、零宽不连字不算数）、有没有超长（按整理以后的码点数，两种连字照常算）
 */
export function tidyContent(
  text: string,
): { ok: true; content: string } | { ok: false; problem: MemoryProblem } {
  const content = text.replace(invisible, '').replace(/\s+/g, ' ').trim();
  if (content.replace(joiners, '').trim() === '') return { ok: false, problem: { code: 'empty' } };
  const chars = [...content].length;
  if (chars > memoryLimits.maxChars) return { ok: false, problem: { code: 'too-long', chars } };
  return { ok: true, content };
}

/** 认不出的编号在报错里最多写几个字符 */
const maxLabelChars = 20;

/** 编号显示用的写法：认得出的是 `#` 加小写，认不出的是原来填的字（截到 20 个字符） */
function refLabel(text: string): string {
  const ref = parseRef(text);
  return ref === undefined ? [...text].slice(0, maxLabelChars).join('') : formatRef(ref);
}

export function createMemoryService({
  storage,
  logger,
}: {
  storage: Pick<Storage, 'listMemories' | 'addMemory' | 'updateMemory' | 'deleteMemories'>;
  logger: Logger;
}): MemoryService {
  // 一个会话的操作排成一串：同一步里的几个工具调用是并发执行的，两个新增同时来时不能都以为「还没满」。
  // 每个会话只留最后一个还没做完的，做完了就去掉；不同会话互不等待
  const tails = new Map<string, Promise<unknown>>();
  function serial<T>(conversationId: string, run: () => Promise<T>): Promise<T> {
    const previous = tails.get(conversationId) ?? Promise.resolve();
    const result = previous.then(run);
    const tail = result.then(
      () => {},
      () => {},
    );
    tails.set(conversationId, tail);
    void tail.then(() => {
      if (tails.get(conversationId) === tail) tails.delete(conversationId);
    });
    return result;
  }

  // 洛璃一次回复里改动了几条：每个会话只记最近那一次回复的（一个会话同时只有一个回复，回复 id 换了就是
  // 上一次已经结束，从 0 重新数），所以条数不超过有过改动的会话数。只在内存里
  const spent = new Map<string, { replyId: string; count: number }>();
  const usedBy = (conversationId: string, replyId: string) => {
    const entry = spent.get(conversationId);
    return entry?.replyId === replyId ? entry.count : 0;
  };

  function editor(by: MemoryActor, reply?: { replyId: string; signal?: AbortSignal }) {
    const backup = keepsBackup[by];
    /** 再改动 count 条会不会超过这次回复的上限（面板的改动不算） */
    const exceeds = (conversationId: string, count: number) =>
      reply !== undefined && usedBy(conversationId, reply.replyId) + count > memoryLimits.perReply;
    /** 改动成功以后记下条数，写一行日志（不记内容、编号） */
    const done = (conversationId: string, msg: string, count: number) => {
      if (reply) {
        spent.set(conversationId, {
          replyId: reply.replyId,
          count: usedBy(conversationId, reply.replyId) + count,
        });
      }
      logger.info({ conversationId, by, count, ...(reply ? { replyId: reply.replyId } : {}) }, msg);
    };
    /** 排进这个会话的那一串；轮到时这次工具调用已经中止的不做 */
    const queued = <T>(conversationId: string, run: () => Promise<T>) =>
      serial(conversationId, async () => {
        reply?.signal?.throwIfAborted();
        return run();
      });
    const fail = (problem: MemoryProblem) => ({ ok: false, problem }) as const;

    const edits: MemoryEditor = {
      add: (conversationId, text) =>
        queued(conversationId, async () => {
          const tidy = tidyContent(text);
          if (!tidy.ok) return tidy;
          const memories = await storage.listMemories(conversationId);
          const same = memories.find((memory) => memory.content === tidy.content);
          if (same) return fail({ code: 'duplicate', ref: same.ref });
          if (memories.length >= memoryLimits.perConversation) return fail({ code: 'full' });
          if (exceeds(conversationId, 1)) return fail({ code: 'reply-limit' });
          const memory = await storage.addMemory({ conversationId, content: tidy.content, by });
          done(conversationId, 'memory.added', 1);
          return { ok: true, memory };
        }),

      update: (conversationId, refText, text) =>
        queued(conversationId, async () => {
          const tidy = tidyContent(text);
          if (!tidy.ok) return tidy;
          const ref = parseRef(refText);
          const memories = await storage.listMemories(conversationId);
          const target = memories.find((memory) => memory.ref === ref);
          if (ref === undefined || !target)
            return fail({ code: 'missing', refs: [refLabel(refText)] });
          const same = memories.find(
            (memory) => memory.ref !== ref && memory.content === tidy.content,
          );
          if (same) return fail({ code: 'duplicate', ref: same.ref });
          if (exceeds(conversationId, 1)) return fail({ code: 'reply-limit' });
          const memory = await storage.updateMemory({
            conversationId,
            ref,
            content: tidy.content,
            by,
            backup,
          });
          if (!memory) return fail({ code: 'missing', refs: [formatRef(ref)] });
          done(conversationId, 'memory.updated', 1);
          return { ok: true, memory };
        }),

      delete: (conversationId, refTexts) =>
        queued(conversationId, async () => {
          // 重复的编号算一个（`#A3F9C2` 和 `a3f9c2` 是同一个）；认不出的按显示的写法去重
          const wanted = new Map<string, string | undefined>();
          for (const text of refTexts) {
            const ref = parseRef(text);
            const label = refLabel(text);
            if (!wanted.has(label)) wanted.set(label, ref);
          }
          const present = new Set(
            (await storage.listMemories(conversationId)).map((memory) => memory.ref),
          );
          const missing = [...wanted]
            .filter(([, ref]) => ref === undefined || !present.has(ref))
            .map(([label]) => label);
          if (missing.length > 0) return fail({ code: 'missing', refs: missing });
          const refs = [...wanted.values()] as string[];
          if (exceeds(conversationId, refs.length)) return fail({ code: 'reply-limit' });
          const result = await storage.deleteMemories({ conversationId, refs, backup });
          if ('missing' in result) {
            return fail({ code: 'missing', refs: result.missing.map(formatRef) });
          }
          done(conversationId, 'memory.deleted', result.deleted.length);
          return { ok: true, deleted: result.deleted };
        }),
    };
    return edits;
  }

  return {
    assistant: (reply) => editor('assistant', reply),
    panel: editor('panel'),
  };
}
