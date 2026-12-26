import { createStore, useStore } from '@luoli/ui/store';
import type {
  ModelSourcesState,
  ModelSourcesStatus,
  SettingItem,
  SettingValue,
  SettingsEvent,
  SettingsKept,
  SettingsPlugin,
  SettingsResponse,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
  StartupItem,
} from '../../server/types';
import { storedValue } from './about-rules';
import { ApiError, settingProblems } from './api';
import { isDown } from './link';
import {
  checkValue,
  cleanValue,
  isValueItem,
  rejectedProblem,
  restoredValue,
  sameValue,
  undoValue,
} from './settings-rules';
import type { Problem } from './settings-rules';
import { withPauses } from './sources-rules';
import { messageOf, without } from './store-util';
import { boundApi } from './sync';

/* 设置的数据层（ADR-0016）：核心服务里各项设置的值，和面板上每一项的保存状态。
   - 读：连上核心服务（含重连）后取一次（GET /api/settings，数据源调 loadSettings）；SSE 的 settings 事件整份换掉各项，
     model-sources 事件只换各来源的暂停状态；
   - 改一项存一项（commit）：先整理、自己查几条明显的，再送（PATCH /api/settings）；存的时候是「保存中」，存好是「已保存 · 撤销」（几秒后消失），
     没存进去时控件里还显示着没存的值，加上原因，能重试、能放弃；一项正在存的时候又改了，等这一次回来再存后一次；
   - 撤销：存之前这一项在设置文件里就送原来的值，不在就送 null（恢复）。原来的样子在存之前记下，不靠响应；
   - 自己这一页存好以后随后到的 settings 事件只换值，不再闪一次「已保存」（已保存只由自己的保存产生）。
   接口来自 boundApi()：正式构建连真的接口，开发模式在浏览器里模拟。 */

interface SettingsState {
  /** 读的状态：loading（第一次的还没回来）、ready、error（第一次就没取到） */
  load: 'loading' | 'ready' | 'error';
  loadError: string;
  /** 各项设置，按名字（环境变量名） */
  items: Record<string, SettingItem>;
  /** 模型来源和各用途选的模型；还没读到是 undefined */
  modelSources: ModelSourcesState | undefined;
  /** 只读的启动项（Bot token 设没设在这里） */
  startup: StartupItem[];
  /** 全部可能出现的工具（发给模型的次序，不管此刻装没装上） */
  tools: SettingsTool[];
  /** 工具的组（启动时定下来，不在 settings 事件里） */
  toolGroups: SettingsToolGroup[];
  /** 插件声明的服务，加今天的请求数 */
  services: SettingsService[];
  /** 插件（ADR-0030）：状态、注册的东西；settings 事件每次都整份带来 */
  plugins: SettingsPlugin[];
  /** 设置文件里原样留着的（只有块名、键名、为什么留着） */
  kept: SettingsKept[];
  /** 核心服务启动时进程的时区（时区未填写时用它）：只在 GET 里有，事件和保存的返回里没有，取到过就沿用上次的；还没取到是空串 */
  systemTimeZone: string;
  /** 没存进去的值（校验没过、核心服务没收）：控件里还显示着它。送出去等回复时也在这里 */
  pending: Record<string, SettingValue>;
  /** 没存进去的原因 */
  errors: Record<string, Problem>;
  /** 正在存的项 */
  busy: Record<string, true>;
  /** 刚存好的项：几秒内能撤销。n 区分这一次和下一次；undo 是撤销时送的值 */
  flash: Record<string, { n: number; undo: SettingValue | null }>;
}

export const settings = createStore<SettingsState>({
  load: 'loading',
  loadError: '',
  items: {},
  modelSources: undefined,
  startup: [],
  tools: [],
  toolGroups: [],
  services: [],
  plugins: [],
  kept: [],
  systemTimeZone: '',
  pending: {},
  errors: {},
  busy: {},
  flash: {},
});
export const useSettings = () => useStore(settings, (s) => s);

/** 「已保存 · 撤销」留多久（毫秒） */
export const FLASH_MS = 6000;

const byName = (items: readonly SettingItem[]) =>
  Object.fromEntries(items.map((item) => [item.name, item]));

/** 这一项此刻控件里该显示的值：没存进去的（或正在存的）优先，其余是存着的；没有这一项（核心服务太旧）为 undefined */
export function valueOf(s: SettingsState, name: string): SettingValue | undefined {
  if (name in s.pending) return s.pending[name];
  return storedValue(s.items, name);
}

/* ---------- 读 ---------- */

let loadGen = 0;
/** settings 事件到过几次：取设置期间有事件到了，事件的比取回来的新 */
let eventN = 0;
/** 模型来源换过几次（事件带来的、改完的回复带来的） */
let sourcesN = 0;
export const sourcesSeq = () => sourcesN;

/* model-sources 事件到过几次，和最近的一次：取整份设置期间到的，取回来的可能更早，要再盖上它。
   整份换过以后（setModelSources）它就旧了，不再用 */
let pausesN = 0;
let pauses: ModelSourcesStatus | undefined;
export const pausesSeq = () => pausesN;

/** 换成这份模型来源（settings 事件、改来源的回复） */
export function setModelSources(modelSources: ModelSourcesState) {
  sourcesN++;
  pauses = undefined;
  settings.set({ modelSources });
}

/** SSE 的 model-sources 事件（开始暂停、到时间、恢复） */
export function applyModelSourcesEvent(ev: ModelSourcesStatus) {
  pausesN++;
  pauses = ev;
  settings.set((s) => (s.modelSources ? { modelSources: withPauses(s.modelSources, ev) } : {}));
}

/**
 * GET 回来的启动项、工具、服务、时区，和插件、留着的设置：loadSettings、refreshInfo 共用。
 * 插件、留着的设置每个 settings 事件都带，取的期间有事件到了（eventN 不等于 seen），事件的比取回来的新
 */
function infoPatch(res: SettingsResponse, s: SettingsState, seen: number) {
  return {
    startup: res.startup,
    tools: res.tools,
    toolGroups: res.toolGroups ?? [],
    services: res.services,
    systemTimeZone: res.systemTimeZone ?? s.systemTimeZone,
    ...(eventN === seen ? { plugins: res.plugins ?? [], kept: res.kept ?? [] } : {}),
  };
}

/** 取一次设置。第一次取不到时 load 成 error（设置的分组里写读取失败和「重试」）；已经取到过的，重连后再取失败就照旧，不换成失败 */
export async function loadSettings(): Promise<void> {
  const gen = ++loadGen;
  const seen = eventN;
  const seenSources = sourcesN;
  const seenPauses = pausesN;
  const had = settings.get().load === 'ready';
  if (!had) settings.set({ load: 'loading', loadError: '' });
  try {
    const res = await boundApi().settings();
    if (gen !== loadGen) return;
    settings.set((s) => {
      const fetched = sourcesN === seenSources ? res.modelSources : s.modelSources;
      return {
        load: 'ready',
        loadError: '',
        items: eventN === seen ? byName(res.items) : s.items,
        modelSources:
          fetched && pauses && pausesN !== seenPauses ? withPauses(fetched, pauses) : fetched,
        ...infoPatch(res, s, seen),
      };
    });
  } catch (e) {
    if (gen !== loadGen || had) return;
    settings.set({ load: 'error', loadError: messageOf(e) });
  }
}

let refreshGen = 0;
/**
 * 悄悄再取一次启动项、工具、服务（打开「工具与服务」「运行信息」时调）：它们和服务今天的请求数只在取的时候更新，settings 事件只带各项。
 * 没读到过的（第一次的读取还没成）不管；取不到就用原来的，不报错，也不换各项（各项有 settings 事件，不被这份盖掉）
 */
export async function refreshInfo(): Promise<void> {
  if (settings.get().load !== 'ready') return;
  const gen = ++refreshGen;
  const seen = eventN;
  try {
    const res = await boundApi().settings();
    if (gen !== refreshGen) return;
    settings.set((s) => infoPatch(res, s, seen));
  } catch {
    /* 用原来的 */
  }
}

/**
 * 一行行换掉，换的那一行里没给的字段（说明、今日调用、每日上限、监听任务数这几样只在 GET 里有）沿用原来的；
 * 事件里已经没有的行（服务被去掉了）不留
 */
function mergeRows<T extends { name: string }>(old: readonly T[], next: readonly T[]): T[] {
  return next.map((row) => ({ ...old.find((x) => x.name === row.name), ...row }));
}

/**
 * SSE 的 settings 事件（别处改了、自己改了）：各项整份换掉。已经在输入的不在这里管，控件自己不盖正在输入的框。
 * 这次修改动了插件的项时事件另带工具、服务此刻的情况（装没装上、缺什么凭据）：换进来，再悄悄取一次（说明、今日调用、
 * 每日上限、监听任务数只在 GET 里有，上限、任务数改了以后要跟着变）
 */
export function applySettingsEvent(ev: SettingsEvent) {
  eventN++;
  settings.set((s) => ({
    items: { ...s.items, ...byName(ev.items) },
    ...(ev.tools ? { tools: mergeRows(s.tools, ev.tools) } : {}),
    ...(ev.services ? { services: mergeRows(s.services, ev.services) } : {}),
    ...(ev.plugins ? { plugins: ev.plugins } : {}),
    ...(ev.kept ? { kept: ev.kept } : {}),
  }));
  setModelSources(ev.modelSources);
  if (ev.tools || ev.services) void refreshInfo();
}

function withoutReason(p: SettingsPlugin): SettingsPlugin {
  const copy = { ...p };
  delete copy.reason;
  return copy;
}

/**
 * 打开、关掉「已安装」成功以后，先把这个插件的状态换成装好、卸掉的样子：请求是等装好才回的，紧接着推的 settings 事件才带新的清单，
 * 不先换这一下，开关和状态会在两者之间闪一次旧的
 */
export function markPluginInstalled(id: string, installed: boolean) {
  settings.set((s) => ({
    plugins: s.plugins.map((p) =>
      p.id === id ? { ...withoutReason(p), status: installed ? 'running' : 'not-installed' } : p,
    ),
  }));
}

/** 一次修改成功以后，把响应里自己送的那几项换进来（别的项的新样子由 settings 事件带来，先到的新事件不被这份响应盖掉） */
export function mergeSaved(saved: readonly SettingItem[], names: readonly string[]) {
  const mine = byName(saved.filter((item) => names.includes(item.name)));
  settings.set((s) => ({ items: { ...s.items, ...mine } }));
}

/** 恢复成功以后：这一项没存进去的值、原因、刚存好的「已保存 · 撤销」都不再有意义 */
export function forgetItemState(name: string) {
  queued.delete(name);
  settings.set((s) => ({
    pending: without(s.pending, name),
    errors: without(s.errors, name),
    flash: without(s.flash, name),
  }));
}

/* ---------- 改 ---------- */

let flashSeq = 0;
/** 一项正在存时又改了：等这一次回来再存后一次（只记最后一次） */
const queued = new Map<string, SettingValue>();

function failureOf(e: unknown, name: string, retry: Problem['retry']): Problem {
  if (e instanceof ApiError && e.status === 400) {
    return { ...rejectedProblem(name, settingProblems(e), e.message), retry };
  }
  // 连不上、500、503：核心服务没响应
  return { code: 'failed', retry };
}

/** 送去存的方式：quiet 是不出行上的「已保存 · 撤销」（撤销本身、恢复、白名单的移除）；retry 是没存进去时「重试」怎么再来 */
interface SendOptions {
  quiet: boolean;
  retry: 'commit' | { undo: SettingValue | null };
}

/** 把一个值送去存 */
async function send(
  name: string,
  value: SettingValue | null,
  { quiet, retry }: SendOptions,
): Promise<boolean> {
  const before = settings.get().items[name];
  const undoTo = undoValue(before);
  settings.set((s) => ({ busy: { ...s.busy, [name]: true }, flash: without(s.flash, name) }));
  let saved: SettingItem[] | undefined;
  let error: unknown;
  try {
    saved = (await boundApi().patchSettings({ [name]: value })).items;
  } catch (e) {
    error = e;
  }
  const next = queued.get(name);
  queued.delete(name);
  const result = saved;
  let n = 0;
  settings.set((s) => {
    const busy = without(s.busy, name);
    if (!result) {
      const problem = failureOf(error, name, retry);
      return {
        busy,
        // 恢复没存进去时，控件里先显示恢复以后的样子
        pending: { ...s.pending, [name]: value ?? restoredValue(s.items[name]) ?? '' },
        errors: {
          ...s.errors,
          [name]: quiet && retry === 'commit' ? { ...problem, quiet: true } : problem,
        },
      };
    }
    // 只取响应里自己送的那一项：别的项的新样子由 settings 事件带来，先到的新事件不被这份响应盖掉
    const mine = result.find((item) => item.name === name);
    const flash =
      quiet || next !== undefined
        ? s.flash
        : { ...s.flash, [name]: { n: (n = ++flashSeq), undo: undoTo } };
    return {
      busy,
      items: mine ? { ...s.items, [name]: mine } : s.items,
      pending: without(s.pending, name),
      errors: without(s.errors, name),
      flash,
    };
  });
  const ok = result !== undefined;
  if (ok && n) {
    setTimeout(() => {
      const cur = settings.get();
      if (cur.flash[name]?.n === n) settings.set({ flash: without(cur.flash, name) });
    }, FLASH_MS);
  }
  if (next !== undefined) void commit(name, next);
  return ok;
}

/**
 * 存一项：整理后和存着的值一样就什么都不做（只清掉没存进去的残留）；自己查几条明显的，不过就不送，原因留在控件里
 * （这一项刚存好的「已保存 · 撤销」随即去掉：一行不能同时写已保存和没存进去）；正在存时记下来，这一次回来再存。
 * 连不上核心服务时什么都不做。quiet：存好不出行上的「已保存 · 撤销」。返回这一次有没有存成（给「移出白名单」的提示用）
 */
export async function commit(
  name: string,
  raw: SettingValue,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<boolean> {
  const s = settings.get();
  const item = s.items[name];
  if (!isValueItem(item) || isDown()) return false;
  const v = cleanValue(item, raw);
  if (s.busy[name]) {
    // 和正在存的是同一个值就不用再排一次
    if (!sameValue(v, s.pending[name])) {
      queued.set(name, v);
      settings.set({ pending: { ...s.pending, [name]: v } });
    }
    return false;
  }
  if (sameValue(v, item.value)) {
    if (name in s.pending || name in s.errors) {
      settings.set({ pending: without(s.pending, name), errors: without(s.errors, name) });
    }
    return false;
  }
  const problem = checkValue(item, v, (other) => storedValue(s.items, other));
  settings.set({
    pending: { ...s.pending, [name]: v },
    errors: problem ? { ...s.errors, [name]: problem } : without(s.errors, name),
    flash: without(s.flash, name),
  });
  if (problem) return false;
  return send(name, v, { quiet, retry: 'commit' });
}

/** 重试：没存进去的那一次再来一遍 */
export function retry(name: string) {
  const s = settings.get();
  const problem = s.errors[name];
  const how = problem?.retry;
  if (s.busy[name] || !how) return;
  if (how === 'commit') {
    if (name in s.pending) void commit(name, s.pending[name], { quiet: problem.quiet });
  } else {
    void send(name, how.undo, { quiet: true, retry: how });
  }
}

/** 放弃没存进去的那次修改，控件回到存着的值 */
export function revert(name: string) {
  queued.delete(name);
  settings.set((s) => ({ pending: without(s.pending, name), errors: without(s.errors, name) }));
}

/** 撤销刚存好的那一次：改回存之前的样子 */
export function undo(name: string) {
  const s = settings.get();
  const flash = s.flash[name];
  if (!flash || s.busy[name] || isDown()) return;
  void send(name, flash.undo, { quiet: true, retry: { undo: flash.undo } });
}

/**
 * 把一项存回原来的值（「运行信息」里恢复以后的「撤销」）：不出行上的「已保存」；没存进去时原因留在这一项的控件上，能重试。
 * 和 commit 不同，不比较「和存着的是不是一样」（恢复以后存着的可能正好和原来的值一样，但来历要回到设置文件）
 */
export function putBack(name: string, value: SettingValue | null): Promise<boolean> {
  if (isDown()) return Promise.resolve(false);
  return send(name, value, { quiet: true, retry: { undo: value } });
}
