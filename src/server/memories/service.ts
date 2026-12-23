import {
  digestParagraphs,
  formatRef,
  parseRef,
  sameMemory,
  type Logger,
  type Memory,
  type MemoryActor,
  type MemoryBackup,
  type Storage,
} from '../../core/index.js';
import { createReplyRecords } from '../reply-records.js';
import type { GroupMemory } from '../types.js';
import { dateMismatches, type DateMismatch } from './dates.js';
import { createMemoryQueue } from './queue.js';
import {
  actorKind,
  backupCutoff,
  checksDates,
  countLimit,
  digestLimits,
  keepsBackup,
  limitsPerReply,
  memoryLimits,
  tidyLimits,
} from './rules.js';
import { createSharedMemories, forPanel, ownerId, type SharedMemories } from './shared.js';
import { createUndoTokens } from './undo.js';

// 记忆的服务（ADR-0019）：记忆的规矩都在这里，洛璃的三个工具和面板的接口都经过它。它在核心的存储上面
// 做这些：一个会话的操作排成一串；整理内容（首尾空白、中间的空白压成一个空格）、查长度；每个会话的条数
// 上限；内容相同的不重复记；认编号（带不带 `#`、大小写都认）；洛璃更新、删除时留底，面板的不留；
// 洛璃一次回复里改动的条数上限（面板、切段时的整理不受限）。洛璃有两个入口：回复里的工具（assistant）、切段时
// 写摘要之前的整理（curate，ADR-0026）。文件和目录不叫 memory：core 的 storage/memory.ts 是内存里的存储。
// 往事（合并成的较早事件的概要，每个会话至多一条）不算普通记忆：洛璃的三个工具、整理、插件都看不到它（按编号找不到，
// 列出的不含它，不占条数），只有合并（merge）和面板能改。
// 几个会话的记忆合并成一份以后（ADR-0042，见 shared.ts），这些会话的操作都落在那一份上：存储按会话取它该用的那份，这里
// 只管排队（见 queue.ts）和条数的上限不同

/**
 * 一次改动不成的原因（工具、面板各自换成自己的说法）：
 * - empty：整理以后内容是空的；too-long：整理以后超过上限，chars 是整理以后的码点数，limit 是上限（往事的另算）；
 * - full：这个会话的记忆已经满了（新增时）；shared 时满的是合并后的那份，上限是它的（见 countLimit）；
 * - duplicate：已有内容相同的记忆（更新时是别的一条），ref 是它的编号（不带 `#`）；
 * - missing：这个会话没有这几条（认不出的编号也算），refs 是显示用的写法：认得出的是 `#` 加小写，
 *   认不出的是原来填的字（截到 20 个字符），按给的先后、不重复；shared 时是合并后的那份里没有；
 * - reply-limit：这次改动会让这次回复改动的条数超过上限（只有洛璃在回复里的改动有）；
 * - date-mismatch：内容里成对的日期和星期对不上，mismatches 是对不上的那几对（洛璃的新增、更新查，整理、插件的新增
 *   也查，面板的不查；见 rules.ts 的 checksDates）
 */
export type MemoryProblem =
  | { code: 'empty' }
  | { code: 'too-long'; chars: number; limit: number }
  | { code: 'full'; shared?: true }
  | { code: 'duplicate'; ref: string }
  | { code: 'missing'; refs: string[]; shared?: true }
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
 * 面板的操作不成的原因：除了 MemoryProblem 里的（reply-limit、date-mismatch 面板不会有），还有
 * - undo-expired：撤销的凭据不对、用过了、过期了、不是这个会话的（从合并后的那份里删的，用它的会话都算）；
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
 * 会话要存在（不存在时存储抛错，接口先查）。新增的总是普通记忆（面板不能新增往事）；更新、删除填往事的编号时动的是
 * 往事（更新的上限是 digestLimits.maxChars；删除时只能删它这一条）
 */
export type PanelMemories = Omit<MemoryEditor, 'delete'> & {
  /**
   * 全部普通记忆（按新增的先后）、往事（没有时为 undefined）和最近 backupDays 天的留底（由新到旧；满 backupDays 天的
   * 不给；往事的留底带着 memory.digest）。是合并后的那份时带 shared，groups 是群聊的记忆里和
   * owner 有关的几条（见 SharedMemories 的 fromGroups）；不是时、没有时、读不出来时是空的
   */
  read(conversationId: string): Promise<{
    memories: Memory[];
    digest?: Memory;
    backups: MemoryBackup[];
    shared?: true;
    groups: GroupMemory[];
  }>;
  /** 删除几条（同 MemoryEditor.delete），另给撤销的凭据 */
  delete(
    conversationId: string,
    refs: readonly string[],
  ): Promise<MemoryOutcome<{ deleted: Memory[]; undo: string }>>;
  /** 清空：删掉全部，连同往事，不留底，已有的留底不动。删了几条时另给撤销的凭据，一条都没有时没有 */
  clear(conversationId: string): Promise<{ deleted: Memory[]; undo?: string }>;
  /**
   * 撤销删除、清空：凭据对应的那几条原样放回（编号、内容、时间、是谁写的都照原样，往事放回成往事），全有或全无：
   * 会超过上限（full，只数普通的）、有编号已被占用、要放回往事时已经有了另一条往事（ref-taken）时一条都不放。删之前就
   * 超过上限的（几个会话的记忆合并、撤销合并以后会有），放回以后不比这几次删除之前多就能放（见 Undoable）。成功以后
   * 凭据作废，没成时留着。不查内容相同
   */
  undo(conversationId: string, token: string): Promise<PanelOutcome<{ memories: Memory[] }>>;
  /**
   * 恢复一条留底：删除的那条记忆照原样回来（已满时 full、编号被占用时 ref-taken）；更新的那条记忆的内容
   * 换回更新之前的（那条记忆不在了时 memory-missing）。往事的留底照样，放回往事（往事已经不在时 memory-missing；
   * 删除的往事放回时已经有了往事 ref-taken）。这个会话没有这条留底、它已满 backupDays 天时
   * backup-missing。成功以后这条留底就没有了。不查内容相同
   */
  restore(conversationId: string, backupId: number): Promise<PanelOutcome<{ memory: Memory }>>;
};

/** 合并开始时取的快照：往事（没有时为 undefined）和全部普通记忆（按新增的先后）。请求里的就是它，写之前照它核对 */
export type MergeSnapshot = { digest?: Memory; memories: Memory[] };

/** merge_memories 交来的改动（编号是模型填的字，照 parseRef 认） */
export type MergeInput = {
  /** 合并后的往事全文；只有整理时可以不填，往事不动 */
  digest?: string;
  update?: ReadonlyArray<{ ref: string; content: string }>;
  delete?: readonly string[];
};

/**
 * 合并交来的改动不合格的一处（工具换成给模型看的字，全部列出）。编号是显示用的写法（同 MemoryProblem 的 missing）：
 * - digest-empty：往事整理以后是空的；digest-too-long：往事超过上限，chars 是整理以后的码点数；
 * - digest-none：原来没有往事，却填了（只有合并以后的整理）；
 * - missing：快照里没有这几条（认不出的编号也算；更新的在前，删除的在后，不重复）；
 * - both：同一条既要更新又要删除；
 * - empty、too-long：更新后的内容整理以后是空的、超过上限；
 * - uid-missing：原来的内容里写着的第一个 uid（这条讲的那个人，见 uidsIn），更新后的内容里没有了；
 * - duplicate：更新后的内容和另一条（别的普通记忆此刻的内容、另一条更新后的内容）相同；
 * - date-mismatch：往事和更新后的内容里成对的日期和星期对不上的（全部，按往事、各条更新的先后）；
 * - 另有合并以后的整理才查的几种，见 TidyStop
 */
export type MergeProblem =
  | { code: 'digest-empty' }
  | { code: 'digest-too-long'; chars: number }
  | { code: 'digest-none' }
  | { code: 'missing'; refs: string[] }
  | { code: 'both'; ref: string }
  | { code: 'empty'; ref: string }
  | { code: 'too-long'; ref: string; chars: number }
  | { code: 'uid-missing'; ref: string; uid: string }
  | { code: 'duplicate'; ref: string; other: string }
  | { code: 'date-mismatch'; mismatches: DateMismatch[] }
  | TidyStop;

/**
 * 合并以后的整理一看就不对的一处（界线见 tidyLimits），before、after 是原来和改了以后的条数、字数（码点）：
 * - too-many-deletes：要删的太多；none-left：取快照时有的删完一条都不剩（不另报删得太多）；
 * - shortened：有一条更新后短了太多；digest-shortened：往事短了太多，before 是几段合起来的
 */
export type TidyStop =
  | { code: 'too-many-deletes' | 'none-left' | 'digest-shortened'; before: number; after: number }
  | { code: 'shortened'; ref: string; before: number; after: number };

/** 不合格的里面，被整理的界线拦下的 */
export const tidyStops = (problems: readonly MergeProblem[]) =>
  problems.filter((problem): problem is TidyStop => 'before' in problem);

/** 合并的改动：往事变没变、更新了几条、删了几条（都是 0 时是「均未改动」） */
export type MergeChanges = { digest: boolean; updated: number; deleted: number };

/**
 * 交一次合并的结果：
 * - 写了（或什么都没变）：changes；
 * - 不合格：problems（全部），什么都没写；
 * - 冲突：要动的记忆、往事在取快照以后被别人改过、删了（往事被改、删了或者有了），什么都没写
 */
export type MergeOutcome =
  | { ok: true; changes: MergeChanges }
  | { ok: false; problems: MergeProblem[] }
  | { ok: false; conflict: true };

/**
 * 一次合并用的（一个会话）：取快照、交改动，都排在这个会话的那一串里。快照记在这次合并里：交改动排到时照它核对，
 * 写成以后换成写了以后的样子，所以同一步里并发的几次交改动排成先后，后排到的照前一次写完的样子核对
 */
export type MemoryMerger = {
  /** 取快照（往事和全部普通记忆），记下来供交改动时核对 */
  snapshot(conversationId: string): Promise<MergeSnapshot>;
  /**
   * 交一次改动（merge_memories）：先照这次合并当前的快照核对（冲突时什么都不做），再检查（不合格的全部列出），再写
   * （全有或全无，一个事务；谁改的是 merge，旧版进留底）。和现在一样的不写：往事内容相同、更新后的内容和原来相同的
   * 不算改动；都没有时什么都不写，changes 全是 0。不受一次回复的上限管。还没取快照时抛错。step 认是不是同一步里一起
   * 交来的（ToolContext 的 stepCalls），只有整理看它
   */
  submit(conversationId: string, input: MergeInput, step: object): Promise<MergeOutcome>;
};

/**
 * 几个会话的记忆合并以后整理一次用的（ADR-0042）：取快照、交改动同 MemoryMerger，另外只算在开始时的那一次合并名下。整理
 * 期间撤销了、又合并了、owner 换了人时，交改动是冲突，什么都不写。交成的（含什么都没变），和记下做完在一个事务里。
 * 一次整理只写一次。她可能在一步里一起交几次，分开收会绕过 tidyLimits，也会只写一部分，所以：
 * - 写成以后再交的抛错，冲突以后的都是冲突；
 * - 被 tidyLimits 拦下以后，同一步里后面的都不看，回的和被拦的那次一样，下一步才能重交；
 * - 别的不合格，同一步里后面的照常收
 */
export type MemoryTidier = MemoryMerger & {
  /** 这个会话用的还是不是开始时的那一次合并的那份，owner 还是不是那个人 */
  current(conversationId: string): Promise<boolean>;
  /** 没有要改的：记下做完。不再是那一次时不记，返回 false。中止了也照记：她已经看过了 */
  finish(conversationId: string): Promise<boolean>;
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
  /**
   * 合并往事（定时的和手动的都是）：replyId 是这次合并的 id（只进日志）。signal 是这次工具调用的中止信号：
   * 排队期间已经中止的不再做（抛出中止的原因）
   */
  merge(run: { replyId: string; signal?: AbortSignal }): MemoryMerger;
  /** 几个会话的记忆合并以后的整理，join 是哪一次合并。别的同 merge */
  tidy(run: { replyId: string; signal?: AbortSignal; join: number }): MemoryTidier;
  /** 面板的操作：不留底，不受一次回复的上限管 */
  readonly panel: PanelMemories;
  /** 几个会话的记忆合并成一份、撤销（ADR-0042） */
  readonly shared: SharedMemories;
};

/**
 * 留底从什么时候起算「还没满 backupDays 天」：changedAt 不早于它的（含）给面板、能恢复。
 * 满 backupDays 天（正好 backupDays 天的也算）的不给
 */
function backupsSince(now: Date): string {
  return new Date(backupCutoff(now) + 1).toISOString();
}

/**
 * 内容里写着的 uid（Telegram 的用户 id）：「uid」（大小写都认，前面不能紧挨着英文字母）后面跟数字，中间可以有空白和
 * 一个冒号（半角、全角），如「uid 5568996608」「（uid 5278607717，@DogeNull）」「UID：123」。按出现的先后，不重复
 */
function uidsIn(text: string): string[] {
  return [...new Set([...text.matchAll(/(?<![A-Za-z])uid\s*[:：]?\s*(\d+)/gi)].map((m) => m[1]!))];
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
 * 再查是不是空的（零宽连字、零宽不连字不算数）、有没有超长（按整理以后的码点数，两种连字照常算）。
 * limit 是上限（默认是一条记忆的，往事的另给）
 */
export function tidyContent(
  text: string,
  limit: number = memoryLimits.maxChars,
): { ok: true; content: string } | { ok: false; problem: MemoryProblem } {
  const content = text.replace(invisible, '').replace(/\s+/g, ' ').trim();
  if (content.replace(joiners, '').trim() === '') return { ok: false, problem: { code: 'empty' } };
  const chars = charCount(content);
  if (chars > limit) return { ok: false, problem: { code: 'too-long', chars, limit } };
  return { ok: true, content };
}

/** 字数按码点 */
const charCount = (text: string) => [...text].length;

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
  active,
  owner = () => undefined,
  groups = () => [],
}: {
  storage: Pick<
    Storage,
    | 'listMemories'
    | 'memoryDigest'
    | 'addMemory'
    | 'updateMemory'
    | 'deleteMemories'
    | 'clearMemories'
    | 'putBackMemories'
    | 'listMemoryBackups'
    | 'restoreMemoryBackup'
    | 'mergeMemories'
    | 'sharedMemoryJoin'
    | 'memoryJoins'
    | 'previewMemoryJoin'
    | 'joinMemories'
    | 'undoMemoryJoin'
    | 'leaveSharedMemory'
    | 'finishMemoryTidy'
    | 'findConversation'
    | 'latestSpeaker'
    | 'overview'
  >;
  logger: Logger;
  /** 现在（新增、改动、留底的时间，留底满没满 backupDays 天，撤销的凭据过没过期）；测试里换掉 */
  now?: () => Date;
  /** 一次回复是不是还没完（见 reply-records.ts） */
  active?: (replyId: string) => boolean;
  /** 此刻设置里的 owner（合并时用，见 shared.ts）；没有填写时为 undefined */
  owner?: () => string | undefined;
  /** 此刻设置里允许的群（chat id）：owner 的会话附上它们的记忆里和他有关的（见 from-groups.ts） */
  groups?: () => readonly string[];
}): MemoryService {
  const undoTokens = createUndoTokens({ now });
  const queue = createMemoryQueue((conversationId) => storage.sharedMemoryJoin(conversationId));
  const shared = createSharedMemories({ storage, queue, undoTokens, owner, groups, logger, now });
  const full = (share: number | undefined): MemoryProblem =>
    share === undefined ? { code: 'full' } : { code: 'full', shared: true };
  const missing = (refs: string[], share: number | undefined): MemoryProblem =>
    share === undefined ? { code: 'missing', refs } : { code: 'missing', refs, shared: true };

  // 洛璃一次回复里改动了几条，每次回复各记各的
  const spent = createReplyRecords(() => ({ count: 0 }), active);

  /**
   * 一种身份的改动：留不留底、查不查日期、受不受一次回复的上限管照 rules.ts。run 是洛璃的这一次回复（整理）：
   * 回复 id 记进日志、按它数一次回复的条数，中止信号让排队期间已经中止的不再做；面板没有
   */
  function editor(
    by: Exclude<MemoryActor, 'merge'>,
    run?: { replyId: string; signal?: AbortSignal },
  ) {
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
      reply !== undefined &&
      spent.of(conversationId, reply.replyId).count + count > memoryLimits.perReply;
    /** 改动成功以后记下条数，写一行日志（不记内容、编号） */
    const done = (conversationId: string, msg: string, count: number) => {
      if (reply) spent.of(conversationId, reply.replyId).count += count;
      logger.info({ conversationId, by, count, ...(run ? { replyId: run.replyId } : {}) }, msg);
    };
    /** 排进这个会话的那一串；轮到时这次工具调用已经中止的不做 */
    const queued = <T>(
      conversationId: string,
      work: (share: number | undefined) => Promise<T>,
    ): Promise<T> =>
      queue.run(conversationId, async (share) => {
        run?.signal?.throwIfAborted();
        return work(share);
      });
    const fail = (problem: MemoryProblem) => ({ ok: false, problem }) as const;

    // 不排队的做法：面板在这个会话的那一串里先看是不是往事，再照普通记忆做
    const now_ = {
      async add(conversationId: string, text: string, share: number | undefined) {
        const tidy = tidyContent(text);
        if (!tidy.ok) return tidy;
        const wrongDates = datesOf(tidy.content);
        if (wrongDates) return fail(wrongDates);
        const memories = await storage.listMemories(conversationId);
        const same = memories.find((memory) => memory.content === tidy.content);
        if (same) return fail({ code: 'duplicate', ref: same.ref });
        if (memories.length >= countLimit(share !== undefined)) return fail(full(share));
        if (exceeds(conversationId, 1)) return fail({ code: 'reply-limit' });
        const memory = await storage.addMemory({
          conversationId,
          content: tidy.content,
          by,
          at: now().toISOString(),
        });
        done(conversationId, 'memory.added', 1);
        return { ok: true as const, memory };
      },

      async update(
        conversationId: string,
        refText: string,
        text: string,
        share: number | undefined,
      ) {
        const tidy = tidyContent(text);
        if (!tidy.ok) return tidy;
        const wrongDates = datesOf(tidy.content);
        if (wrongDates) return fail(wrongDates);
        const ref = parseRef(refText);
        const memories = await storage.listMemories(conversationId);
        const target = memories.find((memory) => memory.ref === ref);
        if (ref === undefined || !target) return fail(missing([refLabel(refText)], share));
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
        if (!memory) return fail(missing([formatRef(ref)], share));
        done(conversationId, 'memory.updated', 1);
        return { ok: true as const, memory };
      },

      async delete(conversationId: string, refTexts: readonly string[], share: number | undefined) {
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
        const unknown = [...wanted]
          .filter(([, ref]) => ref === undefined || !present.has(ref))
          .map(([label]) => label);
        if (unknown.length > 0) return fail(missing(unknown, share));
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
          return fail(missing(result.missing.map(formatRef), share));
        }
        done(conversationId, 'memory.deleted', result.deleted.length);
        return { ok: true as const, deleted: result.deleted };
      },
    };

    const edits: MemoryEditor = {
      add: (conversationId, text) =>
        queued(conversationId, (share) => now_.add(conversationId, text, share)),
      update: (conversationId, refText, text) =>
        queued(conversationId, (share) => now_.update(conversationId, refText, text, share)),
      delete: (conversationId, refTexts) =>
        queued(conversationId, (share) => now_.delete(conversationId, refTexts, share)),
    };
    return { edits, now: now_, queued };
  }

  // 面板的操作：在面板的改动（不留底、不受一次回复的上限管）上面加读、清空、撤销、恢复，都排进这个
  // 会话的那一串。更新、删除先看填的是不是往事的编号：是的话动往事（更新的上限是往事的），不是的照普通记忆做。
  // 日志只记会话、条数（恢复的另带是哪一种留底），不记内容、编号
  const panelEdits = editor('panel');
  const fail = (problem: PanelProblem) => ({ ok: false, problem }) as const;
  /** 这个编号是不是这个会话此刻的往事；是的话给出往事 */
  const digestFor = async (conversationId: string, refText: string) => {
    const ref = parseRef(refText);
    const digest = await storage.memoryDigest(conversationId);
    return ref !== undefined && digest?.ref === ref ? digest : undefined;
  };
  const panel: PanelMemories = {
    add: panelEdits.edits.add,

    update: (conversationId, refText, text) =>
      queue.run(conversationId, async (share) => {
        const digest = await digestFor(conversationId, refText);
        if (!digest) return panelEdits.now.update(conversationId, refText, text, share);
        const tidy = tidyContent(text, digestLimits.maxChars);
        if (!tidy.ok) return tidy;
        const memory = await storage.updateMemory({
          conversationId,
          ref: digest.ref,
          content: tidy.content,
          by: 'panel',
          digest: true,
          at: now().toISOString(),
        });
        if (!memory) {
          return { ok: false, problem: missing([formatRef(digest.ref)], share) } as const;
        }
        logger.info({ conversationId, by: 'panel', count: 1, digest: true }, 'memory.updated');
        return { ok: true, memory };
      }),

    delete: (conversationId, refs) =>
      queue.run(conversationId, async (share) => {
        const scope = { conversationId, shared: share !== undefined };
        /** 给撤销的凭据：删之前有几条，是剩下的加上删掉的普通记忆 */
        const issue = async (memories: readonly Memory[]) => {
          const left = await storage.listMemories(conversationId);
          const count = left.length + memories.filter((memory) => !memory.digest).length;
          return undoTokens.issue(scope, { memories, count });
        };
        // 往事只能单独删（面板一次只删一条）
        const digest = refs.length === 1 ? await digestFor(conversationId, refs[0]!) : undefined;
        const result = digest
          ? await storage.deleteMemories({
              conversationId,
              refs: [digest.ref],
              by: 'panel',
              digest: true,
              at: now().toISOString(),
            })
          : undefined;
        if (result && 'deleted' in result) {
          logger.info({ conversationId, by: 'panel', count: 1, digest: true }, 'memory.deleted');
          return { ok: true, deleted: result.deleted, undo: await issue(result.deleted) };
        }
        const deleted = await panelEdits.now.delete(conversationId, refs, share);
        if (!deleted.ok) return deleted;
        return { ...deleted, undo: await issue(deleted.deleted) };
      }),

    read: (conversationId) =>
      queue.run(conversationId, async (share) => {
        const digest = await storage.memoryDigest(conversationId);
        return {
          memories: await storage.listMemories(conversationId),
          ...(digest ? { digest } : {}),
          backups: await storage.listMemoryBackups(conversationId, { since: backupsSince(now()) }),
          ...(share === undefined ? {} : { shared: true }),
          groups: share === undefined ? [] : await forPanel(logger, shared.fromGroups),
        };
      }),

    clear: (conversationId) =>
      queue.run(conversationId, async (share) => {
        const deleted = await storage.clearMemories(conversationId);
        if (deleted.length === 0) return { deleted };
        logger.info({ conversationId, by: 'panel', count: deleted.length }, 'memory.cleared');
        const count = deleted.filter((memory) => !memory.digest).length;
        const scope = { conversationId, shared: share !== undefined };
        return { deleted, undo: undoTokens.issue(scope, { memories: deleted, count }) };
      }),

    undo: (conversationId, token) =>
      queue.run(conversationId, async (share) => {
        const found = undoTokens.find({ conversationId, shared: share !== undefined }, token);
        if (!found) return fail({ code: 'undo-expired' });
        const { memories, count } = found;
        const present = await storage.listMemories(conversationId);
        const ordinary = memories.filter((memory) => !memory.digest);
        if (present.length + ordinary.length > Math.max(countLimit(share !== undefined), count)) {
          return fail(full(share));
        }
        const digest = await storage.memoryDigest(conversationId);
        const refs = new Set([...present, ...(digest ? [digest] : [])].map((memory) => memory.ref));
        if (memories.some((memory) => refs.has(memory.ref))) return fail({ code: 'ref-taken' });
        // 期间合并过、已经有了另一条往事：同编号已被占用，一条都不放
        if (digest && memories.some((memory) => memory.digest)) return fail({ code: 'ref-taken' });
        const { restored } = await storage.putBackMemories(conversationId, memories);
        undoTokens.revoke(token);
        logger.info({ conversationId, by: 'panel', count: restored.length }, 'memory.put_back');
        return { ok: true, memories: restored };
      }),

    restore: (conversationId, backupId) =>
      queue.run(conversationId, async (share) => {
        const backups = await storage.listMemoryBackups(conversationId, {
          since: backupsSince(now()),
        });
        const backup = backups.find((item) => item.id === backupId);
        if (!backup) return fail({ code: 'backup-missing' });
        if (backup.kind === 'delete' && !backup.memory.digest) {
          const present = await storage.listMemories(conversationId);
          if (present.length >= countLimit(share !== undefined)) return fail(full(share));
        }
        const result = await storage.restoreMemoryBackup(conversationId, backupId);
        if ('failed' in result) return fail({ code: result.failed });
        logger.info(
          {
            conversationId,
            by: 'panel',
            count: 1,
            kind: backup.kind,
            ...(backup.memory.digest ? { digest: true } : {}),
          },
          'memory.restored',
        );
        return { ok: true, memory: result.restored };
      }),
  };

  /**
   * 合并往事：快照和交改动都排进这个会话的那一串（同洛璃的工具），交改动时先核对快照、再检查、再写，见
   * MemoryMerger。写的日志一行 memory.merged（往事变没变、更新、删除几条，合并的 id），不记内容、编号。tidy 时是合并以后的
   * 整理：join 是哪一次合并，current 是此刻还算不算在它名下
   */
  function merger(
    run: { replyId: string; signal?: AbortSignal },
    tidy?: { join: number; current: (share: number | undefined) => boolean },
  ): MemoryMerger {
    const by = 'merge';
    const logged = { by, replyId: run.replyId, ...(tidy ? { tidy: true } : {}) };
    const conflict = (conversationId: string): MergeOutcome => {
      logger.info({ conversationId, ...logged }, 'memory.merge_conflict');
      return { ok: false, conflict: true };
    };
    const queued = <T>(
      conversationId: string,
      work: (share: number | undefined) => Promise<T>,
    ): Promise<T> =>
      queue.run(conversationId, async (share) => {
        run.signal?.throwIfAborted();
        return work(share);
      });
    // 整理：上一次交的是哪一步、怎么样了，这一次还收不收照它定（见 MemoryTidier）
    let last: { step: object; outcome: MergeOutcome } | undefined;
    // 这次合并当前的快照（按会话）：取快照时记下，交成以后换成写了以后的样子；交改动排到时才读。share 是取快照时用的是
    // 哪一份（见 MemoryQueue）
    const snapshots = new Map<string, MergeSnapshot & { share: number | undefined }>();
    return {
      snapshot: (conversationId) =>
        queued(conversationId, async (share) => {
          const digest = await storage.memoryDigest(conversationId);
          const snapshot: MergeSnapshot = {
            ...(digest ? { digest } : {}),
            memories: await storage.listMemories(conversationId),
          };
          snapshots.set(conversationId, { ...snapshot, share });
          return snapshot;
        }),

      submit: (conversationId, input, step) =>
        queued(conversationId, async (share): Promise<MergeOutcome> => {
          const snapshot = snapshots.get(conversationId);
          if (!snapshot) throw new Error('合并尚未取快照');
          if (last) {
            const { outcome } = last;
            if (outcome.ok) throw new Error('这次整理已经写成');
            if ('conflict' in outcome) return outcome;
            if (last.step === step && tidyStops(outcome.problems).length > 0) return outcome;
          }
          const outcome = await submitOnce(conversationId, input, snapshot, share);
          if (tidy) last = { step, outcome };
          return outcome;
        }),
    };

    /** 交一次改动，排到时做：snapshot 是这次合并当前的快照，写成以后换掉；share 是此刻用的是哪一份 */
    async function submitOnce(
      conversationId: string,
      input: MergeInput,
      snapshot: MergeSnapshot & { share: number | undefined },
      share: number | undefined,
    ): Promise<MergeOutcome> {
      const known = new Map(snapshot.memories.map((memory) => [memory.ref, memory]));
      // 编号：认得出、快照里有的才算；重复的更新以后一个为准，重复的删除算一个
      const updates = new Map<string, string>();
      const updateLabels: string[] = [];
      for (const item of input.update ?? []) {
        const ref = parseRef(item.ref);
        if (ref === undefined || !known.has(ref)) updateLabels.push(refLabel(item.ref));
        else updates.set(ref, item.content);
      }
      const deletes = new Set<string>();
      const deleteLabels: string[] = [];
      for (const text of input.delete ?? []) {
        const ref = parseRef(text);
        if (ref === undefined || !known.has(ref)) deleteLabels.push(refLabel(text));
        else deletes.add(ref);
      }

      // 先核对：要动的和往事从取快照以后没被别人改过、删了。期间几个会话的记忆合并过、撤销过，或者这个会话不再用
      // 合并后的那份，也算冲突：往事是照另一份记忆写的
      const current = await storage.listMemories(conversationId);
      const currentDigest = await storage.memoryDigest(conversationId);
      const byRef = new Map(current.map((memory) => [memory.ref, memory]));
      const touched = new Set([...updates.keys(), ...deletes]);
      if (
        share !== snapshot.share ||
        (tidy && !tidy.current(share)) ||
        !sameMemory(currentDigest, snapshot.digest) ||
        [...touched].some((ref) => !sameMemory(byRef.get(ref), known.get(ref)))
      ) {
        return conflict(conversationId);
      }

      // 再检查：不合格的全部列出
      const problems: MergeProblem[] = [];
      // 往事的新全文；没有填写时往事不动。原来没有往事时，整理的不能凭空写一段，留空的（有的模型填空字符串）算没有填写
      let digest: string | undefined;
      if (!tidy || input.digest !== undefined) {
        const written = tidyContent(input.digest ?? '', digestLimits.maxChars);
        const tooLong = !written.ok && written.problem.code === 'too-long';
        if (tidy && !snapshot.digest) {
          if (written.ok || tooLong) problems.push({ code: 'digest-none' });
        } else if (written.ok) {
          digest = written.content;
          const after = charCount(digest);
          const parts = digestParagraphs(snapshot.digest).map(charCount);
          const before = parts.reduce((total, chars) => total + chars, 0);
          const longest = Math.min(Math.max(...parts), digestLimits.maxChars);
          if (tidy && after * tidyLimits.digestPart < longest) {
            problems.push({ code: 'digest-shortened', before, after });
          }
        } else if (written.problem.code === 'too-long') {
          problems.push({ code: 'digest-too-long', chars: written.problem.chars });
        } else problems.push({ code: 'digest-empty' });
      }
      const missing = [...new Set([...updateLabels, ...deleteLabels])];
      if (missing.length > 0) problems.push({ code: 'missing', refs: missing });
      if (tidy && deletes.size > 0) {
        const counts = { before: current.length, after: current.length - deletes.size };
        // 整理期间别处新增的不算剩下的：她看到的全删了，一样不对
        if (!current.some(({ ref }) => known.has(ref) && !deletes.has(ref))) {
          problems.push({ code: 'none-left', ...counts });
        } else if (
          deletes.size > tidyLimits.deletes &&
          deletes.size * tidyLimits.deletesPart > current.length
        ) {
          problems.push({ code: 'too-many-deletes', ...counts });
        }
      }
      for (const ref of updates.keys()) {
        if (deletes.has(ref)) problems.push({ code: 'both', ref: formatRef(ref) });
      }
      const tidied = new Map<string, string>();
      for (const [ref, text] of updates) {
        if (deletes.has(ref)) continue;
        const written = tidyContent(text);
        if (written.ok) {
          tidied.set(ref, written.content);
          const after = charCount(written.content);
          const before = charCount(known.get(ref)!.content);
          if (tidy && after * tidyLimits.contentPart < before) {
            problems.push({ code: 'shortened', ref: formatRef(ref), before, after });
          }
        } else if (written.problem.code === 'too-long') {
          problems.push({
            code: 'too-long',
            ref: formatRef(ref),
            chars: written.problem.chars,
          });
        } else {
          problems.push({ code: 'empty', ref: formatRef(ref) });
          continue;
        }
        // 原来写着的第一个 uid（这条讲的那个人）更新后要还在：删事件片段时她曾把开头的「名字（uid …）：」一起删掉，
        // 记忆就不知道是谁的了。后面别人的 uid 不查：事件片段里提到的人（「11-21 和 Bob（uid 2）去了杭州」）删了是对的
        const [subject] = uidsIn(known.get(ref)!.content);
        if (subject !== undefined && !uidsIn(text).includes(subject)) {
          problems.push({ code: 'uid-missing', ref: formatRef(ref), uid: subject });
        }
      }
      // 内容相同：和写完以后还在的别的记忆比（没更新的用此刻的内容，更新的用更新后的），每一对只报一次
      const after = current
        .filter((memory) => !deletes.has(memory.ref))
        .map((memory) => ({
          ref: memory.ref,
          content: tidied.get(memory.ref) ?? memory.content,
        }));
      const reported = new Set<string>();
      for (const [ref, content] of tidied) {
        for (const other of after) {
          if (other.ref === ref || other.content !== content) continue;
          const pair = [ref, other.ref].sort().join(' ');
          if (reported.has(pair)) continue;
          reported.add(pair);
          problems.push({
            code: 'duplicate',
            ref: formatRef(ref),
            other: formatRef(other.ref),
          });
        }
      }
      const mismatches = [
        ...(digest === undefined ? [] : dateMismatches(digest)),
        ...[...tidied.values()].flatMap((content) => dateMismatches(content)),
      ];
      if (mismatches.length > 0) problems.push({ code: 'date-mismatch', mismatches });
      if (problems.length > 0) {
        for (const { code, before, after } of tidyStops(problems)) {
          logger.warn(
            { conversationId, ...logged, reason: code, before, after },
            'memory.merge_refused',
          );
        }
        return { ok: false, problems };
      }

      // 和现在一样的不算改动
      const digestChanged = digest !== undefined && digest !== snapshot.digest?.content;
      const changed = [...tidied].filter(([ref, content]) => byRef.get(ref)!.content !== content);
      if (!digestChanged && changed.length === 0 && deletes.size === 0) {
        if (tidy && !(await storage.finishMemoryTidy(tidy.join, now().toISOString()))) {
          return conflict(conversationId);
        }
        return { ok: true, changes: { digest: false, updated: 0, deleted: 0 } };
      }
      const result = await storage.mergeMemories({
        conversationId,
        ...(digestChanged ? { digest } : {}),
        updates: changed.map(([ref, content]) => ({ ref, content })),
        deletes: [...deletes],
        expected: {
          memories: [...touched].map((ref) => known.get(ref)!),
          digest: snapshot.digest,
        },
        by,
        at: now().toISOString(),
        ...(tidy ? { tidy: tidy.join } : {}),
      });
      if ('conflict' in result) return conflict(conversationId);
      const { merged } = result;
      const changes = {
        digest: merged.digest !== undefined,
        updated: merged.updated.length,
        deleted: merged.deleted.length,
      };
      logger.info({ conversationId, ...logged, ...changes }, 'memory.merged');
      // 换成写了以后的快照：同一次合并里再交时照它核对
      const updatedByRef = new Map(merged.updated.map((memory) => [memory.ref, memory]));
      const digestNow = merged.digest ?? snapshot.digest;
      snapshots.set(conversationId, {
        share,
        ...(digestNow ? { digest: digestNow } : {}),
        memories: snapshot.memories
          .filter((memory) => !deletes.has(memory.ref))
          .map((memory) => updatedByRef.get(memory.ref) ?? memory),
      });
      return { ok: true, changes };
    }
  }

  function tidier({ join, ...run }: Parameters<MemoryService['tidy']>[0]): MemoryTidier {
    const before = ownerId(owner());
    const current = (share: number | undefined) => share === join && ownerId(owner()) === before;
    return {
      ...merger(run, { join, current }),
      current: (conversationId) => queue.run(conversationId, async (share) => current(share)),
      finish: (conversationId) =>
        queue.run(
          conversationId,
          async (share) =>
            current(share) && (await storage.finishMemoryTidy(join, now().toISOString())),
        ),
    };
  }

  return {
    assistant: (reply) => editor('assistant', reply).edits,
    curate: (run) => editor('curate', run).edits,
    plugin: (name) => ({ add: editor(`plugin:${name}`).edits.add }),
    merge: (run) => merger(run),
    tidy: tidier,
    panel,
    shared,
  };
}
