import { createStore, useStore } from '@luoli/ui/store';
import type { SettingItem } from '../../server/types';
import { ApiError, settingProblems } from './api';
import {
  credDrafted,
  credRejections,
  credValues,
  probeSeconds,
  pruneCredDrafts,
} from './creds-rules';
import type { CredDraft, CredDrafts, CredFoot, CredProblem, ProbeState } from './creds-rules';
import { link } from './link';
import { mergeSaved, settings } from './settings';
import { getSource } from './source';
import { serviceItems, serviceOn } from './tools-rules';

/* 一个服务的凭据的草稿、测试和应用（ADR-0023）。和模型的接口三项（endpoint.ts）一个做法：改了的先是草稿，点「应用」才一起存、
   一起生效（一次 PATCH，一起成败）；「测试」把有草稿的几项连同没改的一起测（POST /api/settings/probe），不保存。
   草稿只留在页面的状态里（这个 store），不进浏览器的存储，刷新就没了；每个服务各自的草稿互不相干；密钥的草稿不写日志。
   应用成功后草稿清掉；没成功时草稿留着，原因写在对应的那一项下面（核心服务指明了哪一项），认不出是哪一项的写在操作条上。
   和核心服务断开时不能应用、不能测试，草稿留着，重连后接着用。数据源是 source.ts 里的 saveSettings、probeSettings。 */

interface ServiceCredState {
  drafts: CredDrafts;
  /** 正在输入的那一项：它的草稿不被「和存着的一样」去掉 */
  focused: string | null;
  /** 这一项下面的红字：核心服务没收、必填的没填 */
  errors: Record<string, CredProblem>;
  /** 不挂在某一项的失败（核心服务没响应、没收但原因里没有这几项）：写在操作条上 */
  foot: CredFoot | null;
  applying: boolean;
  probe: ProbeState;
}

const blank = (): ServiceCredState => ({
  drafts: {},
  focused: null,
  errors: {},
  foot: null,
  applying: false,
  probe: { phase: 'idle' },
});
const BLANK: ServiceCredState = blank();

/** 每个服务一份，按服务名 */
export const serviceCreds = createStore<{ by: Record<string, ServiceCredState> }>({ by: {} });
export const useServiceCreds = (service: string): ServiceCredState =>
  useStore(serviceCreds, (s) => s.by[service] ?? BLANK);

const stateOf = (service: string): ServiceCredState => serviceCreds.get().by[service] ?? BLANK;
function patch(
  service: string,
  f: Partial<ServiceCredState> | ((s: ServiceCredState) => Partial<ServiceCredState>),
) {
  serviceCreds.set((all) => {
    const cur = all.by[service] ?? blank();
    const p = typeof f === 'function' ? f(cur) : f;
    return { by: { ...all.by, [service]: { ...cur, ...p } } };
  });
}
const without = <T>(o: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** 这个服务的各项凭据（设置里的项，照接口的次序） */
export const credItems = (service: string): SettingItem[] =>
  serviceItems(settings.get().items, service, 'credential');

/** 测试的第几次：草稿变了、取消了，上一次还没回来的结果作废 */
const probeGen = new Map<string, number>();
function resetProbe(service: string): ProbeState {
  probeGen.set(service, (probeGen.get(service) ?? 0) + 1);
  return { phase: 'idle' };
}

/** 草稿变了：这一项的红字、操作条上的失败、上一次测试的结果都清掉 */
function touched(service: string, name: string) {
  return {
    errors: without(stateOf(service).errors, name),
    foot: null,
    probe: resetProbe(service),
  };
}

/* ---------- 草稿 ---------- */

/** 改了一项。密钥的 null 是「应用后清除」，字符串是粘贴的新值（空字符串是输入的地方开着、还没粘贴） */
export function setCredDraft(service: string, name: string, v: CredDraft) {
  patch(service, (s) => ({ drafts: { ...s.drafts, [name]: v }, ...touched(service, name) }));
}

/** 去掉一项的草稿（Esc、取消、撤销清除） */
export function dropCredDraft(service: string, name: string) {
  patch(service, (s) => ({ drafts: without(s.drafts, name), ...touched(service, name) }));
}

/** 丢掉这个服务的全部草稿（操作条上的「取消」） */
export function dropCredDrafts(service: string) {
  patch(service, { drafts: {}, errors: {}, foot: null, probe: resetProbe(service) });
}

export function focusCred(service: string, name: string) {
  patch(service, { focused: name });
}

export function blurCred(service: string, name: string) {
  patch(service, (s) => (s.focused === name ? { focused: null } : {}));
  prune();
}

/** 草稿和存着的值一样了（改回去了、别的标签页改成了这个值）就去掉键；正在输入的不去 */
function prune() {
  const items = settings.get().items;
  for (const [service, s] of Object.entries(serviceCreds.get().by)) {
    const next = pruneCredDrafts(serviceItems(items, service, 'credential'), s.drafts, s.focused);
    if (next !== s.drafts) patch(service, { drafts: next });
  }
}
settings.subscribe(prune);

/* ---------- 算数 ---------- */

/** 这个服务有几项草稿 */
export const svcDraftCount = (service: string): number =>
  credDrafted(credItems(service), stateOf(service).drafts).length;

/** 全部服务的草稿数（分组名后面的数字、关页面前问不问用） */
export function svcDraftTotal(): number {
  const items = settings.get().items;
  return Object.entries(serviceCreds.get().by).reduce(
    (n, [service, s]) =>
      n + credDrafted(serviceItems(items, service, 'credential'), s.drafts).length,
    0,
  );
}

/* ---------- 测试 ---------- */

/** 原因：认得的说「核心服务未响应」，核心服务自己报的（503 正在退出等）用它的说明 */
const reachText = (e: unknown) =>
  e instanceof ApiError && e.status !== 0 && e.status !== 400 ? e.message : '核心服务未响应';

/** 测试：有草稿的几项送去（没改的用当前的），不保存。没有草稿时测存着的。连不上核心服务、正在测试、正在应用时什么都不做 */
export async function probeService(service: string): Promise<void> {
  const s = stateOf(service);
  if (s.probe.phase === 'busy' || s.applying || link.get().phase === 'down') return;
  const items = credItems(service);
  const values = credValues(items, s.drafts);
  const gen = (probeGen.get(service) ?? 0) + 1;
  probeGen.set(service, gen);
  // 上一次核心服务没收的红字去掉
  patch(service, { probe: { phase: 'busy' }, errors: {}, foot: null });
  try {
    const res = await getSource().probeSettings({
      service,
      ...(Object.keys(values).length ? { values } : {}),
    });
    if (probeGen.get(service) !== gen) return;
    patch(service, {
      probe: res.ok
        ? { phase: 'ok', seconds: probeSeconds(res.durationMs) }
        : { phase: 'fail', error: res.error },
    });
  } catch (e) {
    if (probeGen.get(service) !== gen) return;
    if (e instanceof ApiError && e.status === 400) {
      const problems = settingProblems(e);
      patch(service, {
        probe: { phase: 'invalid', n: problems?.length || 1 },
        errors: credRejections(
          items.map((i) => i.name),
          problems,
        ),
      });
    } else patch(service, { probe: { phase: 'fail', error: reachText(e) } });
  }
}

/* ---------- 应用 ---------- */

export type ApplyOutcome =
  /** 存下了：这个服务现在启用着没有（停用着时界面说「启用服务后生效」） */
  { ok: true; enabled: boolean } | { ok: false };

/** 应用：有草稿的几项一次送出，一起成败。没有草稿、正在应用、连不上核心服务时什么都不做（undefined） */
export async function applyService(service: string): Promise<ApplyOutcome | undefined> {
  const s = stateOf(service);
  const items = credItems(service);
  const names = credDrafted(items, s.drafts);
  if (!names.length || s.applying || link.get().phase === 'down') return undefined;
  const values = credValues(items, s.drafts);
  patch(service, { applying: true, errors: {}, foot: null, probe: resetProbe(service) });
  try {
    const saved = await getSource().saveSettings(values);
    mergeSaved(saved, names);
    patch(service, (cur) => {
      let drafts = cur.drafts;
      for (const name of names) drafts = without(drafts, name);
      return { applying: false, drafts, errors: {}, foot: null };
    });
    const svc = settings.get().services.find((x) => x.name === service);
    return { ok: true, enabled: svc ? serviceOn({ items: settings.get().items }, svc) : true };
  } catch (e) {
    patch(service, { applying: false });
    if (e instanceof ApiError && e.status === 400) {
      const problems = settingProblems(e);
      const errors = credRejections(
        items.map((i) => i.name),
        problems,
      );
      patch(service, {
        errors,
        foot: Object.keys(errors).length
          ? null
          : { kind: 'rejected', text: problems?.[0]?.text ?? e.message },
      });
    } else patch(service, { foot: { kind: 'failed' } });
    return { ok: false };
  }
}
