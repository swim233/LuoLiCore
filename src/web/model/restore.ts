import { createStore, useStore } from '@luoli/ui/store';
import { ApiError, settingProblems } from './api';
import { promptKey, valueBefore } from './changed-rules';
import type { ChangedRow } from './changed-rules';
import { link } from './link';
import { putBackPrompt, prompts, applyPromptEvent } from './prompts';
import { forgetItemState, mergeSaved, putBack, settings } from './settings';
import type { Problem } from './settings-rules';
import { getSource } from './source';

/* 恢复（「运行信息」里「在面板中修改过的项」那张表的「恢复」钮）：设置的项送 PATCH 的 null（从设置文件里拿掉，回到环境变量或默认值），
   提示词调 POST /api/prompts/:id/restore（删掉覆盖的文件，回到默认内容）。
   - 请求期间这一行的钮不能点（busy）；没成功时原因留在这一行下面（errors，写法同第 7 步：核心服务没收、没响应），钮恢复能点；
   - 成功后这一行从表里消失（来历不再是设置文件、提示词不再是改过的），返回「撤销」：把恢复之前的值再存回去（设置的项送原来的值，
     提示词送原来的内容），不出行上的「已保存」；密钥没有撤销（面板不知道原来的值）；
   - 恢复的那一项正好有草稿（接口三项、提示词）时草稿不动：存着的值变了，草稿照旧，两边一样了就不再算草稿（见 endpoint.ts、prompts.ts）。 */

export interface RestoreState {
  /** 正在恢复的行（ChangedRow.key） */
  busy: Record<string, true>;
  /** 没恢复成的原因 */
  errors: Record<string, Problem>;
}
export const restoring = createStore<RestoreState>({ busy: {}, errors: {} });
export const useRestoring = () => useStore(restoring, (s) => s);

const without = <T>(o: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/* 没恢复成的红字要能消掉：离开「运行信息」时清掉（clearRestoreErrors）；这一项存着的值变了（别处改了、自己又恢复成功了）也清掉。
   出错时记下这一项当时存着的样子，之后设置、提示词一变就对一遍 */
const seen = new Map<string, string>();

function signature(kind: 'setting' | 'prompt', id: string): string {
  if (kind === 'prompt') {
    const p = prompts.get().items.find((x) => x.id === id);
    return p ? JSON.stringify([p.text, p.modified]) : '';
  }
  const item = settings.get().items[id];
  if (!item) return '';
  return JSON.stringify([item.source, item.kind === 'secret' ? item.set : item.value]);
}

function dropStale() {
  const { errors } = restoring.get();
  const stale = Object.keys(errors).filter((key) => {
    const id = key.startsWith(promptKey('')) ? key.slice(promptKey('').length) : null;
    return seen.get(key) !== (id === null ? signature('setting', key) : signature('prompt', id));
  });
  if (!stale.length) return;
  for (const key of stale) seen.delete(key);
  restoring.set((s) => ({
    errors: Object.fromEntries(Object.entries(s.errors).filter(([k]) => !stale.includes(k))),
  }));
}
settings.subscribe(dropStale);
prompts.subscribe(dropStale);

/** 一行没恢复成的红字清掉（右栏「关于此项」关掉、换成别的项时：红字只属于当时看着的那一项） */
export function clearRestoreError(key: string) {
  seen.delete(key);
  if (key in restoring.get().errors) restoring.set((s) => ({ errors: without(s.errors, key) }));
}

/** 全部没恢复成的红字清掉（离开「运行信息」分组时） */
export function clearRestoreErrors() {
  seen.clear();
  if (Object.keys(restoring.get().errors).length) restoring.set({ errors: {} });
}

function fail(row: ChangedRow, e: unknown) {
  seen.set(row.key, signature(row.kind, row.id));
  restoring.set((s) => ({
    busy: without(s.busy, row.key),
    errors: { ...s.errors, [row.key]: failureOf(e, row.id) },
  }));
}

export type RestoreOutcome =
  /** 恢复了；undo 是「撤销」要做的事（密钥没有） */
  { ok: true; undo?: () => Promise<boolean> } | { ok: false };

function failureOf(e: unknown, name: string): Problem {
  if (e instanceof ApiError && e.status === 400) {
    // 恢复只送了这一项：原因指明在别的项上（服务的凭据一起检查，config）时也是这次恢复的原因，写服务给的第一句
    const problems = settingProblems(e);
    const hit = problems?.find((p) => p.name === name) ?? problems?.[0];
    return { code: 'rejected', detail: hit?.text ?? e.message };
  }
  // 409（提示词不能恢复）等别的 4xx：写核心服务说的那一句
  if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
    return { code: 'rejected', detail: e.message };
  }
  return { code: 'failed' };
}

/** 恢复一行。连不上核心服务、这一行正在恢复时什么都不做（undefined） */
export async function restoreRow(row: ChangedRow): Promise<RestoreOutcome | undefined> {
  if (link.get().phase === 'down' || restoring.get().busy[row.key]) return undefined;
  restoring.set((s) => ({
    busy: { ...s.busy, [row.key]: true },
    errors: without(s.errors, row.key),
  }));
  seen.delete(row.key);
  const done = () => restoring.set((s) => ({ busy: without(s.busy, row.key) }));
  if (row.kind === 'prompt') {
    const before = prompts.get().items.find((p) => p.id === row.id)?.text;
    try {
      applyPromptEvent(await getSource().restorePrompt(row.id));
    } catch (e) {
      fail(row, e);
      return { ok: false };
    }
    done();
    return {
      ok: true,
      undo: before === undefined ? undefined : () => putBackPrompt(row.id, before),
    };
  }
  const before = valueBefore(settings.get().items[row.id]);
  try {
    const saved = await getSource().saveSettings({ [row.id]: null });
    mergeSaved(saved, [row.id]);
    forgetItemState(row.id);
  } catch (e) {
    fail(row, e);
    return { ok: false };
  }
  done();
  return {
    ok: true,
    undo: row.secret || before === undefined ? undefined : () => putBack(row.id, before),
  };
}
