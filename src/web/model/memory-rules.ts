import { formatTimeAt } from '@luoli/ui/controls';
import type {
  Memory,
  MemoryBackup,
  MemoryErrorResponse,
  MemoryMergeResult,
} from '../../server/types';

/* 记忆的纯逻辑（ADR-0019）：入口的字、一条的小字、时间的写法、字数怎么数、保存之前自己先查的几条、
   接口的代号换成面板的字、矮的窗口点入口怎么办。不碰界面和网络；状态与操作在 memory.ts。
   界面上的数字（100、200、1500、30）用接口给的上限填，不写死。
   往事（合并成的较早事件的概要，每个会话至多一条，Memory 的 digest）也是一条记忆，只是编号的位置写「往事」、上限另算。 */

/** 接口给的四个数：每个会话最多几条（不算往事）、每条最多几个字（按码点数）、往事最多几个字、留底留几天 */
export interface MemoryLimits {
  perConversation: number;
  maxChars: number;
  digestMaxChars: number;
  backupDays: number;
  /** 这一份是合并后的那份（ADR-0042） */
  shared?: true;
}

/** 还没取到接口给的上限时先用的（和核心服务的 memoryLimits、digestLimits、backupDays 一致；取到以后以接口的为准） */
export const DEFAULT_LIMITS: MemoryLimits = {
  perConversation: 100,
  maxChars: 200,
  digestMaxChars: 1500,
  backupDays: 30,
};

/** 这一条的字数上限：往事的和普通的不一样 */
export const maxCharsOf = (m: Pick<Memory, 'digest'>, limits: MemoryLimits): number =>
  m.digest ? limits.digestMaxChars : limits.maxChars;

/* ---------- 内容的整理和字数 ---------- */

/* 看不见的零宽字符（核心服务整理时也去掉）；零宽连字、零宽不连字有用，留着，但判断是不是空时不算数 */
const INVISIBLE = /\u200B|\u2060|\uFEFF/g;
const JOINERS = /\u200C|\u200D/g;

/** 整理内容：和核心服务同一套（去掉零宽字符，中间的空白压成一个空格，去掉首尾空白）。字数、有没有变、是不是空的都按整理以后的算 */
export function tidyMemory(text: string): string {
  return text.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
}

/** 整理以后的字数（按码点数） */
export function charsOf(text: string): number {
  return [...tidyMemory(text)].length;
}

/** 整理以后是空的（只有零宽连字和空白的也算空） */
export function isEmptyMemory(text: string): boolean {
  return tidyMemory(text).replace(JOINERS, '').trim() === '';
}

type MemoryCheck = { code: 'empty' } | { code: 'too-long'; chars: number };

/** 保存、新增之前自己先查：空的、超过上限（不过就不送，不截断输入） */
export function checkMemory(text: string, maxChars: number): MemoryCheck | null {
  if (isEmptyMemory(text)) return { code: 'empty' };
  const chars = charsOf(text);
  return chars > maxChars ? { code: 'too-long', chars } : null;
}

/** 红字的写法（面板自己先查的，和核心服务给的字一致） */
export function checkText(check: MemoryCheck, maxChars: number): string {
  return check.code === 'empty' ? '记忆内容不能为空' : `记忆内容超过 ${maxChars} 字`;
}

/** 修改框里的内容和这一条现在的内容一样（整理以后）：「保存」等于放弃 */
export const sameContent = (text: string, memory: Memory): boolean =>
  tidyMemory(text) === memory.content;

/** 修改中的草稿：text 是框里的全文，base 是改起时这一条的内容 */
export interface EditDraft {
  text: string;
  base: string;
}

/** 没改过字：和改起时的内容一样（整理以后）。这样的草稿切走时丢掉，那一条在别处变了跟着换成新的 */
export const untouched = (d: EditDraft): boolean => tidyMemory(d.text) === tidyMemory(d.base);

/**
 * 修改框里的字，和要不要提醒已在别处更新：那一条和改起时的不一样了，框里的字又不是正好改成了现在的内容。
 * 没改过字的草稿在内容变时已经换成新的（memory.ts 的 settleDrafts），轮不到提醒
 */
export function editorOf(
  draft: EditDraft | undefined,
  m: Memory,
): { text: string; outdated: boolean } {
  if (!draft) return { text: m.content, outdated: false };
  return { text: draft.text, outdated: m.content !== draft.base && !sameContent(draft.text, m) };
}

/** 修改框下面的提醒 */
export const OUTDATED_NOTICE = '此记忆已在别处更新，保存将覆盖更新后的内容';

/* ---------- 头 ---------- */

/** 头里的「14 / 100」 */
export const countText = (count: number, limit: number): string => `${count} / ${limit}`;

/** 修改框下面的「38 / 200」（整理以后的字数） */
export const charsText = (text: string, maxChars: number): string =>
  `${charsOf(text)} / ${maxChars}`;

/** 「最近的改动」那一页标签后面的数 */
export const backupsLabel = (count: number): string =>
  count > 0 ? `最近的改动 ${count}` : '最近的改动';

/* ---------- 时间 ---------- */

/** 时间的写法：和全站一样的带钟点的那种（组件库的 formatTimeAt：今天写「14:02」，昨天写「昨天 14:02」，更早的写「11-20 14:02」，不是今年的带年份）。按浏览器的时区；时间无效时是空串 */
export function stamp(iso: string, now: Date = new Date()): string {
  return formatTimeAt(Date.parse(iso), now);
}

/** 「来自群聊」一条的日期：「12-20 更新」，按浏览器的时区 */
export function groupUpdatedText(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} 更新`;
}

/** 插件新增的记忆，谁写的是 `plugin:插件名` */
const PLUGIN_BY = 'plugin:';

/**
 * 谁：洛璃（助手的名字，可配置）、面板、整理（切段时的整理，ADR-0026：写的人仍是洛璃，在「洛璃」后面标「整理」，见 byline）、
 * 合并（定期或立即的合并，同整理）、插件（「插件 demo」）
 */
export const whoOf = (by: Memory['createdBy'], assistant: string): string =>
  by === 'panel'
    ? '面板'
    : by === 'curate'
      ? '整理'
      : by === 'merge'
        ? '合并'
        : by.startsWith(PLUGIN_BY)
          ? `插件 ${by.slice(PLUGIN_BY.length)}`
          : assistant;

/**
 * 一条的小字：「洛璃 · 11-20 14:02」；整理写的是「洛璃 · 整理 · 11-20 14:02」，合并写的是「洛璃 · 合并 · 12-19 04:00」
 * （时间的写法见 stamp）；改过的接「 · 面板于 11-22 09:10 更新」，整理、合并改的是「 · 整理于 11-22 09:10 更新」
 * 「 · 合并于 12-20 04:00 更新」。
 * 改过：最后改动的时间晚于新增的时间（没改过时两个相等）
 */
export function byline(m: Memory, assistant: string, now: Date = new Date()): string {
  const by =
    m.createdBy === 'curate' || m.createdBy === 'merge'
      ? `${assistant} · ${whoOf(m.createdBy, assistant)}`
      : whoOf(m.createdBy, assistant);
  const base = `${by} · ${stamp(m.createdAt, now)}`;
  if (m.updatedAt === m.createdAt) return base;
  return `${base} · ${whoOf(m.updatedBy, assistant)}于 ${stamp(m.updatedAt, now)} 更新`;
}

/** 编号的显示：接口里不带 `#`，显示时加上 */
export const refText = (ref: string): string => `#${ref}`;

/** 一条在编号的位置、按钮的名字里怎么叫：普通的是编号，往事写「往事」 */
export const labelOf = (m: Pick<Memory, 'ref' | 'digest'>): string =>
  m.digest ? '往事' : refText(m.ref);

/* ---------- 最近的改动 ---------- */

/**
 * 「删除 · 11-30 14:02」「更新 · 11-30 14:02」；切段时的整理改的写「删除 · 整理 · 11-30 14:02」（changedBy 是 curate；
 * 核心服务太旧没给这一项时按洛璃的算），合并改的写「删除 · 合并 · 11-30 14:02」
 */
export function backupTitle(b: MemoryBackup, now: Date = new Date()): string {
  const by = b.changedBy === 'curate' ? ' · 整理' : b.changedBy === 'merge' ? ' · 合并' : '';
  return `${b.kind === 'delete' ? '删除' : '更新'}${by} · ${stamp(b.changedAt, now)}`;
}

/** 更新的留底、那条记忆（往事的留底看往事）还在时下面一行写现在的内容；已经没了（或删除的留底）是 null */
export function currentOf(
  b: MemoryBackup,
  memories: readonly Memory[],
  digest?: Memory,
): string | null {
  if (b.kind !== 'update') return null;
  const now = b.memory.digest ? digest : memories.find((m) => m.ref === b.memory.ref);
  return now ? `当前内容：${now.content}` : null;
}

/** 最下面一行小字（assistant 是助手的名字，默认「洛璃」） */
export const backupNote = (days: number, assistant: string): string =>
  `${assistant}删除的记忆、更新前的内容保留 ${days} 天，可在此恢复。`;

/* ---------- 出错 ---------- */

/** 哪一个操作 */
export type MemoryOp = 'add' | 'update' | 'delete' | 'clear' | 'undo' | 'restore' | 'merge';

/** 接口出错时的样子：代号加一句话，另带用得上的数 */
type MemoryFailure = Pick<MemoryErrorResponse, 'error'> &
  Partial<Pick<MemoryErrorResponse, 'code' | 'chars' | 'ref'>>;

/** 已满那句话的开头：合并后的那份不是「此会话的」 */
export const fullText = (limits: Pick<MemoryLimits, 'shared'>): string =>
  limits.shared ? '记忆已达上限' : '此会话的记忆已达上限';

/**
 * 接口给的代号换成面板自己的字；不认得的代号显示接口给的那一句。
 * 「已达上限」按操作换字（新增、恢复、撤销各一句）；编号被占用按撤销、恢复各一句
 */
export function problemText(op: MemoryOp, f: MemoryFailure, limits: MemoryLimits): string {
  const n = limits.perConversation;
  switch (f.code) {
    case 'empty':
      return '记忆内容不能为空';
    case 'too-long':
      return `记忆内容超过 ${limits.maxChars} 字`;
    case 'full':
      if (op === 'restore') return `${fullText(limits)}（${n} 条），请先删除几条`;
      if (op === 'undo') return `撤销后将超过上限（${n} 条），请先删除几条`;
      return `${fullText(limits)}（${n} 条）`;
    case 'duplicate':
      return f.ref ? `已有内容相同的记忆 ${refText(f.ref)}` : '已有内容相同的记忆';
    case 'missing':
      return '此记忆已不存在';
    case 'undo-expired':
      return '已无法撤销';
    case 'ref-taken':
      return op === 'restore' ? '编号已被占用，无法恢复' : '编号已被占用，无法撤销';
    case 'backup-missing':
      return '此改动已不存在';
    case 'memory-missing':
      return '此记忆已被删除，无法恢复';
    case 'no-conversation':
      return '此会话已不存在';
    case 'merging':
      return '正在合并往事，请稍后';
    default:
      return f.error;
  }
}

/** 连不上、核心服务出错、没带代号的时候：「未保存：核心服务未响应」 */
export function failedText(op: MemoryOp): string {
  const verb: Record<MemoryOp, string> = {
    add: '未保存',
    update: '未保存',
    delete: '未删除',
    clear: '未清空',
    undo: '未撤销',
    restore: '未恢复',
    merge: '未合并往事',
  };
  return `${verb[op]}：核心服务未响应`;
}

/* ---------- 删除、清空、撤销、恢复以后的提示 ---------- */

export const deletedToast = (n = 1): string => `已删除 ${n} 条记忆`;
export const DIGEST_DELETED_TOAST = '已删除往事';
/** 清空以后的提示：往事跟着清了时写「N 条记忆和往事」，只有往事时写「往事」（n 是普通记忆的条数，不含往事） */
export const clearedToast = (n: number, digest = false): string =>
  !digest ? `已清空 ${n} 条记忆` : n > 0 ? `已清空 ${n} 条记忆和往事` : '已清空往事';
export const UNDONE_TOAST = '已撤销';
export const RESTORED_TOAST = '已恢复';

export const clearTitle = '清空此会话的全部记忆？';
/** 清空前确认框里的话（n 是普通记忆的条数，digest 是有没有往事：清空连往事一起清） */
export const clearDescription = (n: number, digest = false): string =>
  !digest
    ? `共 ${n} 条。清空后数秒内可以撤销。`
    : n > 0
      ? `共 ${n} 条记忆和往事。清空后数秒内可以撤销。`
      : '仅有往事。清空后数秒内可以撤销。';

/* ---------- 合并往事 ---------- */

export const MERGE_LABEL = '合并往事';
export const MERGING_LABEL = '合并中…';
const NOTHING_TO_MERGE = '无需合并往事';
const MERGE_FAILED = '合并往事失败';

/**
 * 合并往事做完以后的提示：「合并往事完成：往事已更新，更新 2 条、删除 5 条」。往事没变时去掉「往事已更新，」，为 0 的项省掉；
 * 三样都是 0 的不会出现（那是「无需合并往事」），万一来了也按「无需合并往事」说
 */
export function mergedToast(r: { digest: boolean; updated: number; deleted: number }): string {
  const counts = [
    ...(r.updated > 0 ? [`更新 ${r.updated} 条`] : []),
    ...(r.deleted > 0 ? [`删除 ${r.deleted} 条`] : []),
  ].join('、');
  const parts = [...(r.digest ? ['往事已更新'] : []), ...(counts ? [counts] : [])];
  return parts.length ? `合并往事完成：${parts.join('，')}` : NOTHING_TO_MERGE;
}

/**
 * 一次合并做完（merge_end 事件）以后的提示条：合并了、不用合并是普通的，失败（出错、超时、冲突、退出时中止，详情只进核心服务的日志）
 * 是红色的。只给本页点的那一次出，定时的不出
 */
export function mergeEndToast(r: MemoryMergeResult): { text: string; danger: boolean } {
  switch (r.result) {
    case 'merged':
      return { text: mergedToast(r), danger: false };
    case 'nothing':
      return { text: NOTHING_TO_MERGE, danger: false };
    case 'failed':
      return { text: MERGE_FAILED, danger: true };
  }
}

/* ---------- 合并后的那份（ADR-0042） ---------- */

export const sharedClearTitle = '清空合并后的全部记忆？';
/** 清空合并后那份的确认框（withPrivate：所有者的私聊在用这一份） */
export function sharedClearDescription(n: number, digest: boolean, withPrivate: boolean): string {
  const what = !digest ? `共 ${n} 条。` : n > 0 ? `共 ${n} 条记忆和往事。` : '仅有往事。';
  const who = withPrivate
    ? '私聊、网页与 CLI 会话均受影响，群聊的记忆不受影响。'
    : '网页与 CLI 会话均受影响。';
  return `${what}${who}清空后数秒内可撤销。`;
}

/* ---------- 开关、矮的窗口 ---------- */

/**
 * 设置里的 LUOLI_MEMORY 开着没有；设置还没读到（或读不到这一项，核心服务太旧）时算开着（不提示，免得闪一下）。
 * 开关关着时提示一条，记忆照常能看、能改
 */
export function memoryOn(item: object | undefined): boolean {
  return (item as { value?: unknown } | undefined)?.value !== false;
}

/** 开关关着时头下面的提示（用户的原话） */
export const OFF_NOTICE = '记忆功能已关闭，无法被读取和修改';
