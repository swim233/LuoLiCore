import { pad2 } from '@luoli/ui/util';
import type { Memory, MemoryBackup, MemoryErrorResponse } from '../../server/types';

/* 记忆的纯逻辑（ADR-0019）：入口的字、一条的小字、时间的写法、字数怎么数、保存之前自己先查的几条、
   接口的代号换成面板的字、矮的窗口点入口怎么办。不碰界面和网络；状态与操作在 memory.ts。
   界面上的字照 .handoff/memory/step-7/spec.md 第 6 节；数字（100、200、30）用接口给的上限填，不写死。 */

/** 接口给的三个数：每个会话最多几条、每条最多几个字（按码点数）、留底留几天 */
export interface MemoryLimits {
  perConversation: number;
  maxChars: number;
  backupDays: number;
}

/** 还没取到接口给的上限时先用的（和核心服务的 memoryLimits、backupDays 一致；取到以后以接口的为准） */
export const DEFAULT_LIMITS: MemoryLimits = { perConversation: 100, maxChars: 200, backupDays: 30 };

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

export type MemoryCheck = { code: 'empty' } | { code: 'too-long'; chars: number };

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

/* ---------- 入口、头 ---------- */

/** 时间线头部的入口：有记忆写「14 条记忆」，没有写「记忆」 */
export const entryLabel = (count: number): string => (count > 0 ? `${count} 条记忆` : '记忆');

/** 头里的「14 / 100」 */
export const countText = (count: number, limit: number): string => `${count} / ${limit}`;

/** 修改框下面的「38 / 200」（整理以后的字数） */
export const charsText = (text: string, maxChars: number): string =>
  `${charsOf(text)} / ${maxChars}`;

/** 「最近的改动」那一页标签后面的数 */
export const backupsLabel = (count: number): string =>
  count > 0 ? `最近的改动 ${count}` : '最近的改动';

/* ---------- 时间 ---------- */

/** 「11-20 14:02」；不是今年的带年份「2025-11-20 14:02」。按浏览器的时区 */
export function stamp(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const year = d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}-`;
  return `${year}${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 谁：洛璃（助手的名字，可配置）、面板、整理（切段时的整理，ADR-0026：写的人仍是洛璃，在「洛璃」后面标「整理」，见 byline） */
export const whoOf = (by: Memory['createdBy'], assistant: string): string =>
  by === 'panel' ? '面板' : by === 'curate' ? '整理' : assistant;

/**
 * 一条的小字：「洛璃 · 11-20 14:02」；整理写的是「洛璃 · 整理 · 11-20 14:02」；
 * 改过的接「 · 面板于 11-22 09:10 更新」，整理改的是「 · 整理于 11-22 09:10 更新」。
 * 改过：最后改动的时间晚于新增的时间（没改过时两个相等）
 */
export function byline(m: Memory, assistant: string, now: Date = new Date()): string {
  const by = m.createdBy === 'curate' ? `${assistant} · 整理` : whoOf(m.createdBy, assistant);
  const base = `${by} · ${stamp(m.createdAt, now)}`;
  if (m.updatedAt === m.createdAt) return base;
  return `${base} · ${whoOf(m.updatedBy, assistant)}于 ${stamp(m.updatedAt, now)} 更新`;
}

/** 编号的显示：接口里不带 `#`，显示时加上 */
export const refText = (ref: string): string => `#${ref}`;

/* ---------- 最近的改动 ---------- */

/** 「删除 · 12-03 14:02」「更新 · 12-03 14:02」；切段时的整理改的写「删除 · 整理 · 12-03 14:02」（changedBy 是 curate；核心服务太旧没给这一项时按洛璃的算） */
export function backupTitle(b: MemoryBackup, now: Date = new Date()): string {
  const by = b.changedBy === 'curate' ? ' · 整理' : '';
  return `${b.kind === 'delete' ? '删除' : '更新'}${by} · ${stamp(b.changedAt, now)}`;
}

/** 更新的留底、那条记忆还在时下面一行写现在的内容；已经没了（或删除的留底）是 null */
export function currentOf(b: MemoryBackup, memories: readonly Memory[]): string | null {
  if (b.kind !== 'update') return null;
  const now = memories.find((m) => m.ref === b.memory.ref);
  return now ? `当前内容：${now.content}` : null;
}

/** 最下面一行小字（assistant 是助手的名字，默认「洛璃」） */
export const backupNote = (days: number, assistant: string): string =>
  `${assistant}删除的记忆、更新前的内容保留 ${days} 天，可在此恢复。`;

/* ---------- 出错 ---------- */

/** 哪一个操作 */
export type MemoryOp = 'add' | 'update' | 'delete' | 'clear' | 'undo' | 'restore';

/** 接口出错时的样子：代号加一句话，另带用得上的数 */
export type MemoryFailure = Pick<MemoryErrorResponse, 'error'> &
  Partial<Pick<MemoryErrorResponse, 'code' | 'chars' | 'ref'>>;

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
      if (op === 'restore') return `此会话的记忆已达上限（${n} 条），请先删除几条`;
      if (op === 'undo') return `撤销后将超过上限（${n} 条），请先删除几条`;
      return `此会话的记忆已达上限（${n} 条）`;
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
  };
  return `${verb[op]}：核心服务未响应`;
}

/* ---------- 删除、清空、撤销、恢复以后的提示 ---------- */

export const deletedToast = (n = 1): string => `已删除 ${n} 条记忆`;
export const clearedToast = (n: number): string => `已清空 ${n} 条记忆`;
export const UNDONE_TOAST = '已撤销';
export const RESTORED_TOAST = '已恢复';

export const clearTitle = '清空此会话的全部记忆？';
export const clearDescription = (n: number): string => `共 ${n} 条。清空后数秒内可以撤销。`;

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

/**
 * 点入口怎么办：窗口里卡片宽而矮（会话卡片按实际的排法排成「side」：2×1、通栏）时弹出框放不下，直接进全屏；
 * 别的排法、全屏里照常开弹出框。「矮」看 layoutOf 给的排法，不看尺寸的名字
 */
export function entryAction(
  place: 'win' | 'full',
  layout: string | null,
): 'popover' | 'fullscreen' {
  return place === 'win' && layout === 'side' ? 'fullscreen' : 'popover';
}
