import {
  formatRef,
  parseRef,
  type Logger,
  type Memory,
  type MemoryActor,
  type MemoryBackup,
  type Storage,
} from '../../core/index.js';
import { dateMismatches, type DateMismatch } from './dates.js';
import {
  actorKind,
  backupDays,
  checksDates,
  keepsBackup,
  limitsPerReply,
  memoryLimits,
} from './rules.js';
import { createUndoTokens } from './undo.js';

// 记忆的服务（ADR-0019）：记忆的规矩都在这里，洛璃的三个工具和面板的接口都经过它。它在核心的存储上面
// 做这些：一个会话的操作排成一串；整理内容（首尾空白、中间的空白压成一个空格）、查长度；每个会话的条数
// 上限；内容相同的不重复记；认编号（带不带 `#`、大小写都认）；洛璃更新、删除时留底，面板的不留；
// 洛璃一次回复里改动的条数上限（面板、切段时的整理不受限）。洛璃有两个入口：回复里的工具（assistant）、切段时
// 写摘要之前的整理（curate，ADR-0026）。文件和目录不叫 memory：core 的 storage/memory.ts 是测试用的内存存储

/**
 * 一次改动不成的原因（工具、面板各自换成自己的说法）：
 * - empty：整理以后内容是空的；too-long：整理以后超过上限，chars 是整理以后的码点数；
 * - full：这个会话的记忆已经满了（新增时）；
 * - duplicate：已有内容相同的记忆（更新时是别的一条），ref 是它的编号（不带 `#`）；
 * - missing：这个会话没有这几条（认不出的编号也算），refs 是显示用的写法：认得出的是 `#` 加小写，
 *   认不出的是原来填的字（截到 20 个字符），按给的先后、不重复；
 * - reply-limit：这次改动会让这次回复改动的条数超过上限（只有洛璃在回复里的改动有）；
 * - date-mismatch：内容里成对的日期和星期对不上，mismatches 是对不上的那几对（只有洛璃的新增、更新查，整理也查）
 */
export type MemoryProblem =
  | { code: 'empty' }
  | { code: 'too-long'; chars: number }
  | { code: 'full' }
  | { code: 'duplicate'; ref: string }
  | { code: 'missing'; refs: string[] }
  | { code: 'reply-limit' }
  | { code: 'date-mismatch'; mismatches: DateMismatch[] };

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

/**
 * 面板的操作不成的原因：除了 MemoryProblem 里的（reply-limit 面板不会有），还有
 * - undo-expired：撤销的凭据不对、用过了、过期了、不是这个会话的；
 * - ref-taken：放回、恢复删除的留底时，编号已被这个会话的别的记忆占用；
 * - backup-missing：这个会话没有这条留底，或者它已经满 backupDays 天；
 * - memory-missing：更新的留底，那条记忆已经不在了
 */
export type PanelProblem =
  | MemoryProblem
  | { code: 'undo-expired' }
  | { code: 'ref-taken' }
  | { code: 'backup-missing' }
  | { code: 'memory-missing' };

export type PanelOutcome<T> = ({ ok: true } & T) | { ok: false; problem: PanelProblem };

/**
 * 面板的操作（ADR-0019）：不留底，不受一次回复的上限管；和洛璃的工具排在这个会话的同一串里。
 * 会话要存在（不存在时存储抛错，接口先查）
 */
export type PanelMemories = Omit<MemoryEditor, 'delete'> & {
  /** 全部记忆（按新增的先后）和最近 backupDays 天的留底（由新到旧；满 backupDays 天的不给） */
  read(conversationId: string): Promise<{ memories: Memory[]; backups: MemoryBackup[] }>;
  /** 删除几条（同 MemoryEditor.delete），另给撤销的凭据 */
  delete(
    conversationId: string,
    refs: readonly string[],
  ): Promise<MemoryOutcome<{ deleted: Memory[]; undo: string }>>;
  /** 清空：删掉全部，不留底，已有的留底不动。删了几条时另给撤销的凭据，一条都没有时没有 */
  clear(conversationId: string): Promise<{ deleted: Memory[]; undo?: string }>;
  /**
   * 撤销删除、清空：凭据对应的那几条原样放回（编号、内容、时间、是谁写的都照原样），全有或全无：
   * 会超过每个会话的上限（full）、有编号已被占用（ref-taken）时一条都不放。成功以后凭据作废，没成时留着。
   * 不查内容相同
   */
  undo(conversationId: string, token: string): Promise<PanelOutcome<{ memories: Memory[] }>>;
  /**
   * 恢复一条留底：删除的那条记忆照原样回来（已满时 full、编号被占用时 ref-taken）；更新的那条记忆的内容
   * 换回更新之前的（那条记忆不在了时 memory-missing）。这个会话没有这条留底、它已满 backupDays 天时
   * backup-missing。成功以后这条留底就没有了。不查内容相同
   */
  restore(conversationId: string, backupId: number): Promise<PanelOutcome<{ memory: Memory }>>;
};

export type MemoryService = {
  /**
   * 洛璃在一次回复里的改动（工具用）：更新、删除留底；这次回复里成功改动的条数（新增、更新各算 1，
   * 删除几条算几条）合计不能超过上限，会超的那一次整个不做。replyId 认是哪一次回复。
   * signal 是这次工具调用的中止信号：排队期间已经中止的不再做（抛出中止的原因）
   */
  assistant(reply: { replyId: string; signal?: AbortSignal }): MemoryEditor;
  /**
   * 切段时写摘要之前的整理（ADR-0026，工具用）：是谁写的、谁改的记成 curate；更新、删除留底；日期和星期照样
   * 核对；内容相同的照样拒绝；不受一次回复的上限管，只受每个会话的条数上限管。replyId 是这次整理的 id（只进
   * 日志）。signal 同 assistant
   */
  curate(run: { replyId: string; signal?: AbortSignal }): MemoryEditor;
  /**
   * 插件经 ctx.memories 新增（ADR-0030）：是谁写的记成 `plugin:插件名`；日期和星期照样核对、内容相同的照样拒绝；
   * 不在回复里，不受一次回复的上限管，只受每个会话的条数上限管。只能新增
   */
  plugin(name: string): Pick<MemoryEditor, 'add'>;
  /** 面板的操作：不留底，不受一次回复的上限管 */
  readonly panel: PanelMemories;
};

const dayMs = 86_400_000;

/**
 * 留底从什么时候起算「还没满 backupDays 天」：changedAt 不早于它的（含）给面板、能恢复。
 * 满 backupDays 天（正好 backupDays 天的也算）的不给
 */
export function backupsSince(now: Date): string {
  return new Date(now.getTime() - backupDays * dayMs + 1).toISOString();
}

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
  now = () => new Date(),
}: {
  storage: Pick<
    Storage,
    | 'listMemories'
    | 'addMemory'
    | 'updateMemory'
    | 'deleteMemories'
    | 'clearMemories'
    | 'putBackMemories'
    | 'listMemoryBackups'
    | 'restoreMemoryBackup'
  >;
  logger: Logger;
  /** 现在（新增、改动、留底的时间，留底满没满 backupDays 天，撤销的凭据过没过期）；测试里换掉 */
  now?: () => Date;
}): MemoryService {
  const undoTokens = createUndoTokens({ now });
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

  /**
   * 一种身份的改动：留不留底、查不查日期、受不受一次回复的上限管照 rules.ts。run 是洛璃的这一次回复（整理）：
   * 回复 id 记进日志、按它数一次回复的条数，中止信号让排队期间已经中止的不再做；面板没有
   */
  function editor(by: MemoryActor, run?: { replyId: string; signal?: AbortSignal }) {
    const kind = actorKind(by);
    const backup = keepsBackup[kind];
    // 一次回复的条数只数受上限管的那种（回复里的工具）
    const reply = limitsPerReply[kind] ? run : undefined;
    /**
     * 洛璃的新增、更新：整理完内容、查完空和长度以后，核对成对的日期和星期；对不上时以错误结束，
     * 什么都不写、不留底、不计入一次回复的条数。面板的不查
     */
    const datesOf = (content: string): MemoryProblem | undefined => {
      if (!checksDates[kind]) return undefined;
      const mismatches = dateMismatches(content);
      return mismatches.length > 0 ? { code: 'date-mismatch', mismatches } : undefined;
    };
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
      logger.info({ conversationId, by, count, ...(run ? { replyId: run.replyId } : {}) }, msg);
    };
    /** 排进这个会话的那一串；轮到时这次工具调用已经中止的不做 */
    const queued = <T>(conversationId: string, work: () => Promise<T>) =>
      serial(conversationId, async () => {
        run?.signal?.throwIfAborted();
        return work();
      });
    const fail = (problem: MemoryProblem) => ({ ok: false, problem }) as const;

    const edits: MemoryEditor = {
      add: (conversationId, text) =>
        queued(conversationId, async () => {
          const tidy = tidyContent(text);
          if (!tidy.ok) return tidy;
          const wrongDates = datesOf(tidy.content);
          if (wrongDates) return fail(wrongDates);
          const memories = await storage.listMemories(conversationId);
          const same = memories.find((memory) => memory.content === tidy.content);
          if (same) return fail({ code: 'duplicate', ref: same.ref });
          if (memories.length >= memoryLimits.perConversation) return fail({ code: 'full' });
          if (exceeds(conversationId, 1)) return fail({ code: 'reply-limit' });
          const memory = await storage.addMemory({
            conversationId,
            content: tidy.content,
            by,
            at: now().toISOString(),
          });
          done(conversationId, 'memory.added', 1);
          return { ok: true, memory };
        }),

      update: (conversationId, refText, text) =>
        queued(conversationId, async () => {
          const tidy = tidyContent(text);
          if (!tidy.ok) return tidy;
          const wrongDates = datesOf(tidy.content);
          if (wrongDates) return fail(wrongDates);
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
            at: now().toISOString(),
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
          const result = await storage.deleteMemories({
            conversationId,
            refs,
            by,
            backup,
            at: now().toISOString(),
          });
          if ('missing' in result) {
            return fail({ code: 'missing', refs: result.missing.map(formatRef) });
          }
          done(conversationId, 'memory.deleted', result.deleted.length);
          return { ok: true, deleted: result.deleted };
        }),
    };
    return edits;
  }

  // 面板的操作：在面板的改动（不留底、不受一次回复的上限管）上面加读、清空、撤销、恢复，都排进这个
  // 会话的那一串。日志只记会话、条数（恢复的另带是哪一种留底），不记内容、编号
  const panelEdits = editor('panel');
  const fail = (problem: PanelProblem) => ({ ok: false, problem }) as const;
  const panel: PanelMemories = {
    add: panelEdits.add,
    update: panelEdits.update,

    async delete(conversationId, refs) {
      const result = await panelEdits.delete(conversationId, refs);
      if (!result.ok) return result;
      return { ...result, undo: undoTokens.issue(conversationId, result.deleted) };
    },

    read: (conversationId) =>
      serial(conversationId, async () => ({
        memories: await storage.listMemories(conversationId),
        backups: await storage.listMemoryBackups(conversationId, { since: backupsSince(now()) }),
      })),

    clear: (conversationId) =>
      serial(conversationId, async () => {
        const deleted = await storage.clearMemories(conversationId);
        if (deleted.length === 0) return { deleted };
        logger.info({ conversationId, by: 'panel', count: deleted.length }, 'memory.cleared');
        return { deleted, undo: undoTokens.issue(conversationId, deleted) };
      }),

    undo: (conversationId, token) =>
      serial(conversationId, async () => {
        const memories = undoTokens.find(conversationId, token);
        if (!memories) return fail({ code: 'undo-expired' });
        const present = await storage.listMemories(conversationId);
        if (present.length + memories.length > memoryLimits.perConversation) {
          return fail({ code: 'full' });
        }
        const refs = new Set(present.map((memory) => memory.ref));
        if (memories.some((memory) => refs.has(memory.ref))) return fail({ code: 'ref-taken' });
        const { restored } = await storage.putBackMemories(conversationId, memories);
        undoTokens.revoke(token);
        logger.info({ conversationId, by: 'panel', count: restored.length }, 'memory.put_back');
        return { ok: true, memories: restored };
      }),

    restore: (conversationId, backupId) =>
      serial(conversationId, async () => {
        const backups = await storage.listMemoryBackups(conversationId, {
          since: backupsSince(now()),
        });
        const backup = backups.find((item) => item.id === backupId);
        if (!backup) return fail({ code: 'backup-missing' });
        if (backup.kind === 'delete') {
          const present = await storage.listMemories(conversationId);
          if (present.length >= memoryLimits.perConversation) return fail({ code: 'full' });
        }
        const result = await storage.restoreMemoryBackup(conversationId, backupId);
        if ('failed' in result) return fail({ code: result.failed });
        logger.info(
          { conversationId, by: 'panel', count: 1, kind: backup.kind },
          'memory.restored',
        );
        return { ok: true, memory: result.restored };
      }),
  };

  return {
    assistant: (reply) => editor('assistant', reply),
    curate: (run) => editor('curate', run),
    plugin: (name) => ({ add: editor(`plugin:${name}`).add }),
    panel,
  };
}
