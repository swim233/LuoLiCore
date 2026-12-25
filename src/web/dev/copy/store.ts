import { createStore } from '@luoli/ui/store';
import type { State } from './api';
import { Refused, Unreachable, api } from './client';
import { problems, toParts, toText } from './parts';
import { buildRows, follow, labelsOf, lostKey, sameParts } from './rows';
import type { Draft, Filter, Row } from './rows';

export const SAVE_CONFLICT = '文件已被其他程序修改，未保存。请核对原文后重试。';
export const UNDO_CONFLICT = '文件已被其他程序修改，无法撤销此处。';
/** 草稿对应的那一句找不到了 */
export const LOST = '此处文字已不存在，无法保存。';

interface Ui extends Filter {
  data: State | null;
  /** 连不上服务 */
  down: boolean;
  /** 服务连得上、但读状态出错时它给的话 */
  failure: string;
  /** 正在保存或撤销 */
  busy: boolean;
  selected: string | null;
  /** 没保存的字，按行的 key */
  drafts: Record<string, Draft>;
  /** 某一句上次保存、撤销没成的原因，按行的 key */
  notes: Record<string, string>;
}

export const store = createStore<Ui>({
  data: null,
  down: false,
  failure: '',
  busy: false,
  selected: null,
  drafts: {},
  notes: {},
  query: '',
  area: '',
  only: 'all',
  exact: null,
});

const without = <T>(map: Record<string, T>, key: string): Record<string, T> => {
  const rest = { ...map };
  delete rest[key];
  return rest;
};

const setNote = (key: string, note: string) =>
  store.set((s) => ({ notes: note ? { ...s.notes, [key]: note } : without(s.notes, key) }));

/**
 * 换上服务端的新状态。草稿、提示、选中的那一句跟着它指的那一句走。
 * ours 是刚保存、撤销过的行：它们的字是自己改的，不算「被别的东西改过」。返回换了 key 的行
 */
function apply(next: State, ours: ReadonlySet<string> = new Set()) {
  const s = store.get();
  const before = s.data?.entries ?? [];
  const found = follow(before, next.entries);
  const known = new Set(before.map((e) => e.id));
  const moved = new Map<string, string>();
  const drafts: Record<string, Draft> = {};
  /** 没保存的字还在、这一句却被别的东西改过的 */
  const touched: string[] = [];
  /** 文件里现在就是草稿里的字，草稿和它的提示都用不着了 */
  const settled: string[] = [];
  for (const [key, draft] of Object.entries(s.drafts)) {
    const entry = found.get(key);
    // 对不上任何一句、或者两份草稿对到了同一句：原样留着
    if (!entry || drafts[entry.id]) {
      moved.set(key, lostKey(draft));
      drafts[lostKey(draft)] = draft;
      continue;
    }
    moved.set(key, entry.id);
    if (draft.text === toText(entry.parts, labelsOf(entry.vars))) {
      settled.push(entry.id);
      continue;
    }
    if (!ours.has(key) && !sameParts(draft.entry.parts, entry.parts)) touched.push(entry.id);
    drafts[entry.id] = { ...draft, entry };
  }
  // 没有草稿、这一句又没了：换成对不上任何一行的 key，免得指到接过这个 id 的句子上
  const to = (key: string) =>
    moved.get(key) ?? found.get(key)?.id ?? (known.has(key) ? `gone:${key}` : key);
  const notes = Object.fromEntries(Object.entries(s.notes).map(([k, v]) => [to(k), v]));
  // 当时就说出来，让用户先看到新的原文，再决定要不要按保存
  for (const id of touched) notes[id] = SAVE_CONFLICT;
  for (const id of settled) delete notes[id];
  const selected = s.selected === null ? null : to(s.selected);
  store.set({ data: next, drafts, notes, selected, down: false, failure: '' });
  return to;
}

/** 请求出错：连不上记下来；别的把服务给的话交给 refused */
function fail(e: unknown, refused: (status: number, message: string) => void) {
  if (e instanceof Unreachable) store.set({ down: true });
  else if (e instanceof Refused) refused(e.status, e.message);
  else throw e;
}

/** 读一次状态。返回原来的 key 现在是哪个 */
export async function refresh(): Promise<(key: string) => string> {
  try {
    return apply(await api.state());
  } catch (e) {
    fail(e, (_, message) => store.set({ down: false, failure: message }));
    return (key) => key;
  }
}

export async function pollCheck() {
  try {
    const check = await api.check();
    store.set((s) => (s.data ? { data: { ...s.data, check }, down: false } : {}));
  } catch (e) {
    fail(e, () => undefined);
  }
}

export function rowsNow() {
  const { data, drafts } = store.get();
  return data ? buildRows(data, drafts) : null;
}

export function setFilter(patch: Partial<Filter>) {
  store.set({ exact: null, ...patch });
}

export const select = (key: string) => store.set({ selected: key });

let drafted = 0;

export function edit(row: Row, text: string) {
  const entry = row.entry ?? store.get().drafts[row.key]?.entry;
  if (!entry) return;
  // 改回了现在的字：没有要保存的了
  if (row.entry && text === toText(row.parts, row.labels)) return discard(row.key);
  store.set((s) => {
    const seq = s.drafts[row.key]?.seq ?? ++drafted;
    return { drafts: { ...s.drafts, [row.key]: { seq, text, entry } } };
  });
  // 保存没过的原因是照刚才的字说的；「文件被改过」还成立，留着
  if (store.get().notes[row.key] !== SAVE_CONFLICT) setNote(row.key, '');
}

export function discard(key: string) {
  store.set((s) => ({ drafts: without(s.drafts, key) }));
  setNote(key, '');
}

export async function save(key: string) {
  const s = store.get();
  const draft = s.drafts[key];
  const row = rowsNow()?.byKey.get(key);
  const entry = row?.entry;
  if (s.busy || !draft || !row || !entry || entry.locked !== undefined) return;
  const parts = toParts(draft.text, row.labels);
  if (problems(parts, row.labels).length > 0) return;
  store.set({ busy: true });
  try {
    const next = await api.save(entry.id, entry.rev, entry.parts, parts);
    // 发出去以后又打的字照样留着
    if (store.get().drafts[key]?.text === draft.text) discard(key);
    else setNote(key, '');
    apply(next, new Set([key]));
  } catch (e) {
    if (e instanceof Refused && e.status === 409) {
      // 不自动重发：换上新的内容，由用户再按一次
      await refresh();
      const at = Object.entries(store.get().drafts).find(([, d]) => d.seq === draft.seq)?.[0];
      if (at !== undefined) setNote(at, SAVE_CONFLICT);
    } else fail(e, (_, message) => setNote(key, message));
  } finally {
    store.set({ busy: false });
  }
}

export async function undo(row: Row) {
  const change = row.change;
  if (!change || store.get().busy) return;
  store.set({ busy: true });
  setNote(row.key, '');
  try {
    apply(await api.undo(change.key), new Set([row.key]));
  } catch (e) {
    if (e instanceof Refused && e.status === 409) {
      const to = await refresh();
      const at = rowsNow()?.changed.find((r) => r.change?.key === change.key)?.key;
      setNote(at ?? to(row.key), UNDO_CONFLICT);
    } else fail(e, (_, message) => setNote(row.key, message));
  } finally {
    store.set({ busy: false });
  }
}

export async function undoAll() {
  if (store.get().busy) return;
  store.set({ busy: true, notes: {} });
  try {
    const ours = new Set(rowsNow()?.changed.flatMap((r) => (r.change ? [r.key] : [])));
    const next = await api.undoAll();
    apply(next, ours);
    // 撤不了的还留在改动里：切到「已修改」并选中第一处，让它看得见
    const failed = new Set(next.failed);
    const left = (rowsNow()?.changed ?? []).filter((r) => r.change && failed.has(r.change.key));
    for (const r of left) setNote(r.key, UNDO_CONFLICT);
    if (left[0])
      store.set({ only: 'changed', area: '', query: '', exact: null, selected: left[0].key });
  } catch (e) {
    fail(e, (_, message) => store.set({ failure: message }));
  } finally {
    store.set({ busy: false });
  }
}
