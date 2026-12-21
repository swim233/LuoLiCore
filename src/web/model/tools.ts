import { useMemo } from 'react';
import { createStore, useStore } from '@luoli/ui/store';
import type { SettingValue, SettingsService, SettingsToolGroup } from '../../server/types';
import { ApiError, settingProblems } from './api';
import { isDown } from './link';
import { mergeSaved, settings, useSettings } from './settings';
import { problemText } from './settings-rules';
import { without } from './store-util';
import { boundApi } from './sync';
import { groupToggleValues, serviceItems, stopNeedsConfirm, toolToggleValues } from './tools-rules';
import type { ToolsData } from './tools-rules';

/* 「工具与服务」里开关的状态和操作（ADR-0023）：拨一组的开关、拨一个工具的开关、启用和停用服务，都是马上送出（PATCH /api/settings），
   成功后把响应里自己送的那几项换进来（别的标签页改了由 settings 事件带来）。存的时候开关旁边转圈（busy），这期间不能再拨；
   没存进去时返回一句原因（界面用底部的提示写），开关回到存着的样子（存着的值没动）。停用先过确认框（有监听任务在用时，见 tools-rules.ts 的 stopNeedsConfirm）。 */

interface ToolsUiState {
  /** 正在存的开关：g:组的 id、t:工具名、s:服务名 */
  busy: Record<string, true>;
  /** 停用的确认框开着：是哪个服务（服务名） */
  stopping: string | null;
}

export const toolsUi = createStore<ToolsUiState>({ busy: {}, stopping: null });
export const useToolsUi = () => useStore(toolsUi, (s) => s);

type SettingsSlice = Pick<
  ReturnType<typeof settings.get>,
  'items' | 'tools' | 'toolGroups' | 'services'
>;
const dataOf = ({ items, tools, toolGroups, services }: SettingsSlice): ToolsData => ({
  items,
  tools,
  groups: toolGroups,
  services,
});

/** 现在手里的设置（组、工具、服务、各项） */
function toolsData(): ToolsData {
  return dataOf(settings.get());
}

/** 画这一分组用的数据（组件里用；别的标签页改了、事件来了跟着变） */
export function useToolsData(): ToolsData {
  const { items, tools, toolGroups, services } = useSettings();
  return useMemo(
    () => dataOf({ items, tools, toolGroups, services }),
    [items, tools, toolGroups, services],
  );
}

/** 没存进去的一句话：核心服务没收（config 写它给的那句话，别的写「未接受」加它的话）、没响应 */
export function switchFailText(e: unknown): string {
  if (e instanceof ApiError && e.status === 400) {
    const first = settingProblems(e)?.[0];
    if (first?.code === 'config') return first.text;
    return problemText({ code: 'rejected', detail: first?.text ?? e.message }, '');
  }
  return problemText({ code: 'failed' }, '');
}

/** 把几个开关一起送出去：成功返回 null，没存进去返回原因；正在存、连不上核心服务时什么都不做（undefined） */
async function sendSwitches(
  key: string,
  values: Record<string, SettingValue>,
): Promise<string | null | undefined> {
  if (toolsUi.get().busy[key] || isDown() || !Object.keys(values).length) {
    return undefined;
  }
  toolsUi.set((s) => ({ busy: { ...s.busy, [key]: true } }));
  try {
    const saved = (await boundApi().patchSettings(values)).items;
    mergeSaved(saved, Object.keys(values));
    return null;
  } catch (e) {
    return switchFailText(e);
  } finally {
    toolsUi.set((s) => ({ busy: without(s.busy, key) }));
  }
}

/** 拨一组的开关（送什么见 groupToggleValues） */
export function toggleGroup(g: SettingsToolGroup, on: boolean) {
  return sendSwitches('g:' + g.id, groupToggleValues(g, toolsData(), on));
}

/** 拨一个工具的开关 */
export function toggleTool(tool: string, on: boolean) {
  const values = toolToggleValues(toolsData(), tool, on);
  return values ? sendSwitches('t:' + tool, values) : Promise.resolve(undefined);
}

/** 启用（马上送）、停用：有监听任务在用就先开确认框（返回 'confirm'），没有就直接停用 */
export function toggleService(s: SettingsService, on: boolean) {
  const item = serviceItems(settings.get().items, s.name, 'enabled')[0];
  if (!item) return Promise.resolve(undefined);
  if (!on && stopNeedsConfirm(s)) {
    toolsUi.set({ stopping: s.name });
    return Promise.resolve('confirm' as const);
  }
  return sendSwitches('s:' + s.name, { [item.name]: on });
}

/** 确认框里点了「停用」：送出去，确认框关掉；没存进去返回原因 */
export async function confirmStop(service: string) {
  toolsUi.set({ stopping: null });
  const s = settings.get().services.find((x) => x.name === service);
  const item = serviceItems(settings.get().items, service, 'enabled')[0];
  if (!s || !item) return undefined;
  return sendSwitches('s:' + service, { [item.name]: false });
}

/** 确认框关掉（点「返回」、Esc） */
export function cancelStop() {
  toolsUi.set({ stopping: null });
}
