import { toast } from '@luoli/ui/overlay';
import { createStore, useStore } from '@luoli/ui/store';
import type { SettingsKept, SettingsPlugin } from '../../server/types';
import { ApiError } from './api';
import { isDown } from './link';
import {
  keptId,
  keptRequest,
  pluginTitle,
  rememberRegistered,
  uninstallNeedsConfirm,
} from './plugins-rules';
import type { Registered } from './plugins-rules';
import { markPluginInstalled, mergeSaved, settings } from './settings';
import { without } from './store-util';
import { boundApi } from './sync';
import { switchFailText } from './tools';

/* 「工具与服务」里插件的操作（ADR-0030）：拨「已安装」的开关、删设置文件里留着的设置。
   - 拨开关马上送（PATCH /api/settings，名字是插件的「已安装」那一项）。核心服务等插件装好才回：这期间开关显示成新的值、旁边写「安装中」；
     装好了换成运行中，旁边写几秒「已安装」；装不上（核心服务已经把设置改回去）开关回到关，原因写在这个插件这一行上，下一次拨、装好以后去掉。
     这一行这时不在眼前（换了分页、分组，关了设置）时改用提示条，断线时装没装上说不准，不出。卸载没成时插件照旧在运行，行上没有地方写，也用提示条。
   - 关掉：它的服务有监听任务在用时先开确认框（见 plugins-rules.ts 的 uninstallNeedsConfirm）。
   - 删留着的设置：先过确认框，送 DELETE /api/settings/kept，成功后换成返回的清单（别的标签页由 settings 事件带来）。
   状态按插件清单里的 id 记。 */

interface PluginsUiState {
  /** 正在送的「已安装」：插件 id → 新的值 */
  want: Record<string, boolean>;
  /** 没装上的原因（核心服务回的）：插件 id → 一句话 */
  failed: Record<string, string>;
  /** 刚装好的几个：开关旁边写「已安装」 */
  fresh: Record<string, true>;
  /** 卸载的确认框开着：是哪个插件（id） */
  uninstalling: string | null;
  /** 删除留着的设置的确认框开着：是哪一处（keptId） */
  forgetting: string | null;
  /** 正在删的一处（keptId） */
  forgetBusy: string | null;
  /** 运行中的插件注册着的东西：插件 id → 注册的，重新安装的几秒里右栏照它画（见 rememberRegistered） */
  ran: Record<string, Registered>;
}

export const pluginsUi = createStore<PluginsUiState>({
  want: {},
  failed: {},
  fresh: {},
  uninstalling: null,
  forgetting: null,
  forgetBusy: null,
  ran: {},
});
export const usePluginsUi = () => useStore(pluginsUi, (s) => s);

// 设置有变化就记一次运行中的插件注册着的东西
const remember = () => {
  const prev = pluginsUi.get().ran;
  const next = rememberRegistered(prev, settings.get().plugins);
  if (next !== prev) pluginsUi.set({ ran: next });
};
settings.subscribe(remember);
remember();

const pluginOf = (id: string): SettingsPlugin | undefined =>
  settings.get().plugins.find((p) => p.id === id);

/** 「已安装」写多久（毫秒） */
const FRESH_MS = 2000;
const freshTimers = new Map<string, ReturnType<typeof setTimeout>>();
function clearFresh(id: string) {
  clearTimeout(freshTimers.get(id));
  freshTimers.delete(id);
  if (pluginsUi.get().fresh[id]) pluginsUi.set((s) => ({ fresh: without(s.fresh, id) }));
}
function markFresh(id: string) {
  clearFresh(id);
  pluginsUi.set((s) => ({ fresh: { ...s.fresh, [id]: true } }));
  freshTimers.set(
    id,
    setTimeout(() => clearFresh(id), FRESH_MS),
  );
}

/** 画着一个插件的地方（列表的行、详情的标题栏），各自答得出此刻看不看得见 */
const places = new Map<string, Set<() => boolean>>();
export function watchPlugin(id: string, visible: () => boolean): () => void {
  const set = places.get(id) ?? new Set();
  places.set(id, set.add(visible));
  return () => void set.delete(visible);
}
const inSight = (id: string): boolean => [...(places.get(id) ?? [])].some((visible) => visible());

/** 核心服务明说没成的（装不上 400，存不进去 500）。断线、超时的说不准：它可能还在装，装好以后面板才连上 */
const refused = (e: unknown): boolean =>
  e instanceof ApiError && (e.status === 400 || e.status === 500);

/** 把新的「已安装」送出去：成功时换成装好、卸掉的样子；没装上记下原因。正在送、连不上核心服务时什么都不做 */
async function sendInstalled(p: SettingsPlugin, on: boolean): Promise<void> {
  const name = p.installedSetting;
  if (!name || pluginsUi.get().want[p.id] !== undefined || isDown()) return;
  clearFresh(p.id);
  pluginsUi.set((s) => ({ want: { ...s.want, [p.id]: on }, failed: without(s.failed, p.id) }));
  const id = 'plugin:' + p.id;
  try {
    const saved = (await boundApi().patchSettings({ [name]: on })).items;
    mergeSaved(saved, [name]);
    markPluginInstalled(p.id, on);
    if (on && inSight(p.id)) markFresh(p.id);
    else if (on) toast(`已安装：${pluginTitle(p)}`, { id });
  } catch (e) {
    const reason = switchFailText(e);
    pluginsUi.set((s) => ({ failed: { ...s.failed, [p.id]: reason } }));
    if (!on) toast(reason, { id, tone: 'danger' });
    else if (refused(e) && !inSight(p.id))
      toast(`安装失败：${pluginTitle(p)}`, { id, tone: 'danger' });
  } finally {
    pluginsUi.set((s) => ({ want: without(s.want, p.id) }));
  }
}

/** 拨「已安装」：打开马上送；关掉时它的服务有监听任务在用就先开确认框，没有就直接关 */
export function togglePlugin(p: SettingsPlugin, on: boolean): Promise<void> {
  if (!on && uninstallNeedsConfirm(p, settings.get().services)) {
    pluginsUi.set({ uninstalling: p.id });
    return Promise.resolve();
  }
  return sendInstalled(p, on);
}

/** 确认框里点了「卸载」 */
export function confirmUninstall(id: string): Promise<void> {
  pluginsUi.set({ uninstalling: null });
  const p = pluginOf(id);
  return p ? sendInstalled(p, false) : Promise.resolve();
}

/** 确认框关掉（点「返回」、Esc） */
export function cancelUninstall() {
  pluginsUi.set({ uninstalling: null });
}

/* ---------- 留着的设置 ---------- */

/** 点了某一处的「删除」：开确认框 */
export function askForget(k: SettingsKept) {
  pluginsUi.set({ forgetting: keptId(k) });
}

/** 确认框关掉 */
export function cancelForget() {
  pluginsUi.set({ forgetting: null });
}

/** 没删成的一句话：核心服务回了说明的用它的，没响应写核心服务未响应 */
const forgetFailText = (e: unknown): string =>
  e instanceof ApiError && e.status !== 0 ? e.message : '核心服务未响应';

/** 删一处：成功返回 null，没删成返回原因；正在删、连不上核心服务时什么都不做（undefined） */
export async function confirmForget(k: SettingsKept): Promise<string | null | undefined> {
  pluginsUi.set({ forgetting: null });
  if (pluginsUi.get().forgetBusy || isDown()) return undefined;
  pluginsUi.set({ forgetBusy: keptId(k) });
  try {
    const res = await boundApi().deleteKept(keptRequest(k));
    settings.set({ kept: res.kept });
    return null;
  } catch (e) {
    return forgetFailText(e);
  } finally {
    pluginsUi.set({ forgetBusy: null });
  }
}
