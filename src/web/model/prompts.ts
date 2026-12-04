import { createStore, useStore } from '@luoli/ui/store';
import type { PromptItem, PromptProblem } from '../../server/types';
import { ApiError, promptProblems } from './api';
import { link } from './link';
import { checkPrompt, isPromptDraft } from './prompts-rules';
import { getSource } from './source';
import { boundApi } from './sync';

/* 提示词的数据层（ADR-0016）：核心服务里十四个提示词（人设在最前）的内容，和面板上每一份的编辑（草稿）与保存状态。
   - 读：连上核心服务（含重连）后取一次（GET /api/prompts，数据源调 loadPrompts）；SSE 的 prompts 事件按 id 换掉那一个；
   - 草稿：编辑器里改了的全文，留在页面的状态里（这个 store）：回列表、切到别的分组、关掉全屏再打开都还在，刷新就没了，不进浏览器的存储；
     整理（去掉首尾空白）以后和现在生效的内容一样就不算草稿；
   - 保存（PUT /api/prompts/:id）：先照核心服务的规矩自己查（见 prompts-rules.ts），查不过不送；成功后草稿清掉；
     核心服务没收（400）时原因写在编辑框下面，没响应时写在保存条上；两种草稿都留着；
   - 和核心服务断开时不能保存，草稿留着，重连后接着用。
   恢复默认内容不在这里（第 9 步的「运行信息」）。
   数据源是 source.ts 里的 loadPrompts、savePrompt。 */

/**
 * 一份提示词没保存成的原因：核心服务没收（400，带各条原因）、核心服务回了别的 4xx 又没带原因（太长 413 等，message 是它说的那一句）、
 * 没响应（连不上、5xx）
 */
export type PromptError =
  | { kind: 'rejected'; problems: PromptProblem[] }
  | { kind: 'refused'; message: string }
  | { kind: 'failed' };

export interface PromptsState {
  /** 读的状态：loading（第一次的还没回来）、ready、error（第一次就没取到） */
  load: 'loading' | 'ready' | 'error';
  loadError: string;
  /** 十四个提示词，照接口给的次序（人设在最前） */
  items: PromptItem[];
  /** 编辑器里改过的全文，按 id */
  drafts: Record<string, string>;
  /** 编辑器打开着的那一份（回列表是 null） */
  open: string | null;
  /** 正在输入的那一份：它的草稿不被「和现在生效的一样」去掉 */
  focused: string | null;
  /** 正在保存的 */
  saving: Record<string, true>;
  /** 没保存成的原因 */
  errors: Record<string, PromptError>;
}

export const prompts = createStore<PromptsState>({
  load: 'loading',
  loadError: '',
  items: [],
  drafts: {},
  open: null,
  focused: null,
  saving: {},
  errors: {},
});
export function usePrompts(): PromptsState;
export function usePrompts<R>(selector: (s: PromptsState) => R): R;
export function usePrompts<R>(selector?: (s: PromptsState) => R) {
  return useStore(prompts, selector ?? ((s) => s as unknown as R));
}

const without = <T>(o: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 这一份此刻编辑器里该显示的全文：有编辑就是编辑，没有是现在生效的 */
export function textOf(s: PromptsState, id: string): string | undefined {
  if (id in s.drafts) return s.drafts[id];
  return s.items.find((p) => p.id === id)?.text;
}

/** 算草稿的几份（id，照列表的次序） */
export function draftedIds(s: Pick<PromptsState, 'items' | 'drafts'>): string[] {
  return s.items
    .filter((p) => p.id in s.drafts && isPromptDraft(p, s.drafts[p.id]!))
    .map((p) => p.id);
}

/* ---------- 读 ---------- */

let loadGen = 0;
/** 取提示词期间到的 prompts 事件（按 id）：事件的比取回来的新 */
let recent = new Map<string, PromptItem>();

/** 取一次提示词。第一次取不到时 load 成 error（分组里写读取失败和「重试」）；已经取到过的，重连后再取失败就照旧 */
export async function loadPrompts(): Promise<void> {
  const gen = ++loadGen;
  recent = new Map();
  const had = prompts.get().load === 'ready';
  if (!had) prompts.set({ load: 'loading', loadError: '' });
  try {
    const res = await boundApi().prompts();
    if (gen !== loadGen) return;
    prompts.set((s) => ({
      load: 'ready',
      loadError: '',
      items: res.prompts.map((p) => recent.get(p.id) ?? p),
      open: res.prompts.some((p) => p.id === s.open) ? s.open : null,
    }));
    prune();
  } catch (e) {
    if (gen !== loadGen || had) return;
    prompts.set({ load: 'error', loadError: messageOf(e) });
  }
}

/** SSE 的 prompts 事件（别处保存了、自己保存了）：按 id 换掉那一个。已经编辑的草稿不动 */
export function applyPromptEvent(item: PromptItem) {
  recent.set(item.id, item);
  prompts.set((s) => ({
    items: s.items.some((p) => p.id === item.id)
      ? s.items.map((p) => (p.id === item.id ? item : p))
      : [...s.items, item],
  }));
  prune();
}

/** 保存的接口（DataSource.savePrompt 用）：成功返回新的样子，失败抛 ApiError */
export async function savePromptText(id: string, text: string): Promise<PromptItem> {
  return boundApi().savePrompt(id, text);
}

/** 恢复默认内容的接口（DataSource.restorePrompt 用）：成功返回新的样子，失败抛 ApiError */
export async function restorePromptText(id: string): Promise<PromptItem> {
  return boundApi().restorePrompt(id);
}

/* ---------- 草稿 ---------- */

/** 编辑器里改了一份：存下全文，上一次没保存成的原因清掉 */
export function setPromptDraft(id: string, text: string) {
  prompts.set((s) => ({ drafts: { ...s.drafts, [id]: text }, errors: without(s.errors, id) }));
}

/** 丢掉一份的草稿（「放弃」） */
export function dropPromptDraft(id: string) {
  prompts.set((s) => ({ drafts: without(s.drafts, id), errors: without(s.errors, id) }));
}

export function openPrompt(id: string | null) {
  prompts.set({ open: id });
}

export function focusPrompt(id: string | null) {
  prompts.set({ focused: id });
  if (id === null) prune();
}

/** 草稿和现在生效的内容一样（整理以后）的去掉，免得盖住以后别处保存的新内容；正在输入的不去 */
function prune() {
  const s = prompts.get();
  const drop = Object.keys(s.drafts).filter((id) => {
    const item = s.items.find((p) => p.id === id);
    return item && id !== s.focused && !isPromptDraft(item, s.drafts[id]!);
  });
  if (drop.length) {
    prompts.set({
      drafts: Object.fromEntries(Object.entries(s.drafts).filter(([k]) => !drop.includes(k))),
    });
  }
}

/* ---------- 保存 ---------- */

/** 保存没成功的原因：400 带各条原因的是「没收」；别的 4xx（没带原因）写服务说的那一句；连不上、5xx 是「没响应」 */
function errorOf(e: unknown): PromptError {
  if (!(e instanceof ApiError)) return { kind: 'failed' };
  const problems = promptProblems(e);
  if (e.status === 400 && problems.length) return { kind: 'rejected', problems };
  if (e.status >= 400 && e.status < 500) return { kind: 'refused', message: e.message };
  return { kind: 'failed' };
}

/** 保存一份的草稿：成功 true（草稿清掉），没成功 false（草稿留着，原因在 errors）；没有草稿、正在保存、连不上核心服务时什么都不做（undefined） */
export async function savePromptDraft(id: string): Promise<boolean | undefined> {
  const s = prompts.get();
  const item = s.items.find((p) => p.id === id);
  const text = s.drafts[id];
  if (!item || text === undefined || !isPromptDraft(item, text)) return undefined;
  if (s.saving[id] || link.get().phase === 'down') return undefined;
  // 自己先查：不过不送（红字在编辑器里一直写着，这里只是不让它出去）
  if (checkPrompt(id, text, item.variables).length) return undefined;
  prompts.set((cur) => ({
    saving: { ...cur.saving, [id]: true },
    errors: without(cur.errors, id),
  }));
  try {
    const saved = await getSource().savePrompt(id, text.trim());
    prompts.set((cur) => ({
      saving: without(cur.saving, id),
      items: cur.items.map((p) => (p.id === id ? saved : p)),
      drafts: without(cur.drafts, id),
    }));
    return true;
  } catch (e) {
    const error = errorOf(e);
    prompts.set((cur) => ({
      saving: without(cur.saving, id),
      errors: { ...cur.errors, [id]: error },
    }));
    return false;
  }
}

/**
 * 把一份提示词的内容原样存回去（「运行信息」里恢复默认内容以后的「撤销」）：不看草稿、不查变量（存回去的是原来生效的内容）。
 * 成功 true；没成功 false，原因记在这一份上（编辑器里看得到）
 */
export async function putBackPrompt(id: string, text: string): Promise<boolean> {
  if (link.get().phase === 'down') return false;
  prompts.set((cur) => ({ errors: without(cur.errors, id) }));
  try {
    const saved = await getSource().savePrompt(id, text);
    applyPromptEvent(saved);
    return true;
  } catch (e) {
    prompts.set((cur) => ({ errors: { ...cur.errors, [id]: errorOf(e) } }));
    return false;
  }
}
