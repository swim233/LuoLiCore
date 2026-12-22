import type {
  SettingItem,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
} from '../../server/types';

/* 「工具与服务」的纯逻辑（ADR-0023）：工具的组和服务的状态、开关怎么由接口的数据合成、拨开关送什么、用量那一行的字、
   停用的确认框、一组工具和一个服务各自有哪些项。不碰界面和网络；状态与操作在 tools.ts，界面在 widgets/settings/Tools.tsx、ToolDetail.tsx。
   一切照接口给的画：不认具体的插件名、服务名、工具名。字照 .handoff/tool-settings/step-8/spec.md 的初稿。 */

/** 画这一分组要用的东西（settings 数据层里现有的） */
export interface ToolsData {
  items: Readonly<Record<string, SettingItem>>;
  tools: readonly SettingsTool[];
  groups: readonly SettingsToolGroup[];
  services: readonly SettingsService[];
}

const unique = (xs: readonly string[]) => [...new Set(xs)];

/* ---------- 开关是哪一项设置、开没开 ---------- */

/** 开关项的值：不是开关、没有这一项时是 undefined */
function switchValue(item: SettingItem | undefined): boolean | undefined {
  return item && item.kind === 'switch' && typeof item.value === 'boolean' ? item.value : undefined;
}

/** 一个工具的开关是哪一项设置（owner 是 { role: 'tool', tool }）；接口里没有时没有 */
export function toolSwitchName(
  items: Readonly<Record<string, SettingItem>>,
  tool: string,
): string | undefined {
  return Object.values(items).find((i) => i.owner?.role === 'tool' && i.owner.tool === tool)?.name;
}

/** 工具的开关开着没有：看设置里它的开关项（别的标签页改了马上跟着变），没有这一项时用工具行上的 enabled */
export function toolOn(data: Pick<ToolsData, 'items'>, tool: SettingsTool): boolean {
  const name = toolSwitchName(data.items, tool.name);
  return (name !== undefined ? switchValue(data.items[name]) : undefined) ?? tool.enabled;
}

/** 一个服务的某一类项（启用、每日请求上限、监听最短间隔、凭据） */
export function serviceItems(
  items: Readonly<Record<string, SettingItem>>,
  service: string,
  role: 'enabled' | 'max-requests' | 'min-interval' | 'credential',
): SettingItem[] {
  return Object.values(items).filter(
    (i) => i.owner?.role === role && 'service' in i.owner && i.owner.service === service,
  );
}

/** 服务的开关开着没有：看设置里的 <服务名>_ENABLED，没有这一项时用服务行上的 enabled */
export function serviceOn(data: Pick<ToolsData, 'items'>, s: SettingsService): boolean {
  const item = serviceItems(data.items, s.name, 'enabled')[0];
  return switchValue(item) ?? s.enabled;
}

/** 服务缺几项凭据：接口给的缺的凭据；没给时数 env 里没设的 */
export function missingCount(s: SettingsService): number {
  return s.missing?.length ?? s.env.filter((e) => !e.set).length;
}

/* ---------- 一组工具 ---------- */

interface GroupStatus {
  /** 开关显示成开 */
  on: boolean;
  /** 开关不能拨 */
  locked: boolean;
  /** 右边写的状态；正常不写 */
  text?: string;
  /** 前面带警示的点（没装上） */
  warn?: boolean;
}

/** 一组里的工具行（接口的 tools 里没有的名字跳过） */
export function groupTools(g: SettingsToolGroup, data: Pick<ToolsData, 'tools'>): SettingsTool[] {
  return g.tools.flatMap((name) => data.tools.filter((t) => t.name === name));
}

/** 一项设置给人看的名称：插件的项有 title，没有时写变量名 */
export const itemTitle = (items: Readonly<Record<string, SettingItem>>, name: string): string =>
  items[name]?.title ?? name;

/** 有总开关（master）的组：总开关开着没有；没有总开关的组算开着 */
export function masterOn(g: SettingsToolGroup, data: Pick<ToolsData, 'items'>): boolean {
  if (!g.master) return true;
  return switchValue(data.items[g.master]) ?? true;
}

/**
 * 一组的状态和开关：
 * - 组里的工具缺凭据没装上：「未安装：尚未填写 {凭据的名称}」，缺几项时「未安装：缺少 n 项凭据」，有警示的点，开关不能拨；
 * - 要服务的组、一个服务都没安装：有服务凭据齐了但停用着时「服务均已停用」，否则「未安装：请至少安装一个服务」，开关不能拨；
 * - 这一组这次运行用不了（unavailable）：「不可用」，有警示的点，开关照旧能拨；
 * - 总开关（master）关着、组里的工具全关着：「已关闭」，开关显示关；关了一部分：「部分关闭」；
 *   有总开关、只有一个工具的组（图像描述生成）只看总开关：单独关掉那个工具不写「已关闭」，开关仍是开。
 * 开关：组里有工具开着就是开
 */
export function groupStatus(g: SettingsToolGroup, data: ToolsData): GroupStatus {
  const tools = groupTools(g, data);
  const lacking = unique(tools.filter((t) => !t.installed).flatMap((t) => t.missing ?? []));
  if (lacking.length) {
    return {
      on: false,
      locked: true,
      warn: true,
      text:
        lacking.length === 1
          ? `未安装：尚未填写 ${itemTitle(data.items, lacking[0])}`
          : `未安装：缺少 ${lacking.length} 项凭据`,
    };
  }
  if (g.needsService && !data.services.some((s) => s.installed)) {
    const allDisabled = data.services.some((s) => missingCount(s) === 0 && !serviceOn(data, s));
    return allDisabled
      ? { on: false, locked: true, text: '服务均已停用' }
      : { on: false, locked: true, warn: true, text: '未安装：请至少安装一个服务' };
  }
  const off = tools.filter((t) => !toolOn(data, t)).length;
  // 这次运行用不了（历史消息：检索库打不开）：不管开关，状态写「不可用」；开关照旧能拨
  if (g.unavailable) {
    return { on: off < tools.length, locked: false, warn: true, text: '不可用' };
  }
  if (!masterOn(g, data)) return { on: false, locked: false, text: '已关闭' };
  if (g.master && tools.length === 1) return { on: true, locked: false };
  if (off === tools.length) return { on: false, locked: false, text: '已关闭' };
  if (off > 0) return { on: true, locked: false, text: '部分关闭' };
  return { on: true, locked: false };
}

/** 组里一个工具的开关：组锁着、总开关关着时显示关、不能拨 */
export function toolSwitch(
  g: SettingsToolGroup,
  data: ToolsData,
  tool: SettingsTool,
): { on: boolean; locked: boolean } {
  const locked = groupStatus(g, data).locked || !masterOn(g, data);
  return { on: !locked && toolOn(data, tool), locked };
}

/**
 * 拨一组的开关送什么（设置的名字 → 开关）：没有总开关的组是这一组全部工具的开关，关全关、开全开；
 * 有总开关的组（记忆）关：只送总开关；开：总开关加上各工具的开关全开
 */
export function groupToggleValues(
  g: SettingsToolGroup,
  data: ToolsData,
  on: boolean,
): Record<string, boolean> {
  const values: Record<string, boolean> = {};
  if (g.master) {
    values[g.master] = on;
    if (!on) return values;
  }
  for (const t of groupTools(g, data)) {
    const name = toolSwitchName(data.items, t.name);
    if (name) values[name] = on;
  }
  return values;
}

/** 拨一个工具的开关送什么；这个工具没有开关项时没有 */
export function toolToggleValues(
  data: Pick<ToolsData, 'items'>,
  tool: string,
  on: boolean,
): Record<string, boolean> | undefined {
  const name = toolSwitchName(data.items, tool);
  return name ? { [name]: on } : undefined;
}

/** 来源的小字：「插件 exa」「核心服务」 */
export const fromText = (plugin?: string): string => (plugin ? `插件 ${plugin}` : '核心服务');

/** 这一组所属的插件声明的、不是哪个服务的凭据 */
export function groupCredentials(
  g: SettingsToolGroup,
  data: Pick<ToolsData, 'items'>,
): SettingItem[] {
  if (!g.plugin) return [];
  return Object.values(data.items).filter(
    (i) =>
      i.owner?.role === 'credential' &&
      !('service' in i.owner && i.owner.service) &&
      i.owner.plugin === g.plugin,
  );
}

/** 这一组所属的插件的设置项（「参数」那一节） */
export function groupParams(g: SettingsToolGroup, data: Pick<ToolsData, 'items'>): SettingItem[] {
  if (!g.plugin) return [];
  return Object.values(data.items).filter(
    (i) => i.owner?.role === 'setting' && i.owner.plugin === g.plugin,
  );
}

/** 这一组里测试凭据要测的那个工具：第一个能测试的 */
export function groupProbeTool(
  g: SettingsToolGroup,
  data: Pick<ToolsData, 'tools'>,
): SettingsTool | undefined {
  return groupTools(g, data).find((t) => t.testable);
}

/* ---------- 用量 ---------- */

/** 用量条：已用的、上限、条的比例（超过上限时画满，数照实写）、右边的数 */
export interface QuotaView {
  title: string;
  used: number;
  cap: number;
  ratio: number;
  text: string;
}

export function quotaView(title: string, used: number, cap: number): QuotaView {
  return {
    title,
    used,
    cap,
    ratio: cap > 0 ? Math.min(1, Math.max(0, used / cap)) : used > 0 ? 1 : 0,
    text: `${used} / ${cap}`,
  };
}

/** 一组里声明了每天上限的工具的用量条 */
export function groupQuotas(g: SettingsToolGroup, data: Pick<ToolsData, 'tools'>): QuotaView[] {
  return groupTools(g, data).flatMap((t) =>
    t.quota ? [quotaView(t.quota.title, t.quota.today, t.quota.max)] : [],
  );
}

/** 「今日调用 n 次，失败 m 次」：组里各工具的今日调用之和；一次都没有时「今日尚未调用」；接口没给调用数（读调用表出错）时没有这一行 */
export function callsLine(
  g: SettingsToolGroup,
  data: Pick<ToolsData, 'tools'>,
): string | undefined {
  const given = groupTools(g, data).filter((t) => t.callsToday);
  if (!given.length) return undefined;
  const total = given.reduce((n, t) => n + t.callsToday!.total, 0);
  const failed = given.reduce((n, t) => n + t.callsToday!.failed, 0);
  return total > 0 ? `今日调用 ${total} 次，失败 ${failed} 次` : '今日尚未调用';
}

/* ---------- 服务 ---------- */

export interface ServiceStatus {
  /** 开关显示成开 */
  on: boolean;
  /** 开关不能拨 */
  locked: boolean;
  /** 右边写的状态；正常不写 */
  text?: string;
  warn?: boolean;
  /** 右栏标题上的小标签 */
  tag: '已安装' | '未安装' | '已停用';
}

/**
 * 服务的状态：缺凭据「未安装：缺少 n 项凭据」（有警示的点，开关不能拨）；凭据齐了、开关关着「已停用」；
 * 凭据齐了、开关开着却没安装上（不该出现）「未安装」
 */
export function serviceStatus(s: SettingsService, data: Pick<ToolsData, 'items'>): ServiceStatus {
  const lacking = missingCount(s);
  if (lacking > 0) {
    return {
      on: false,
      locked: true,
      warn: true,
      text: `未安装：缺少 ${lacking} 项凭据`,
      tag: '未安装',
    };
  }
  if (!serviceOn(data, s)) return { on: false, locked: false, text: '已停用', tag: '已停用' };
  if (!s.installed) return { on: true, locked: false, text: '未安装', warn: true, tag: '未安装' };
  return { on: true, locked: false, tag: '已安装' };
}

/** 服务今天的请求数和每日上限：上限用设置里此刻的值（改了马上跟着变），没有时用服务行上的；服务行没给请求数时当 0 */
export function serviceQuota(
  s: SettingsService,
  data: Pick<ToolsData, 'items'>,
): QuotaView | undefined {
  const item = serviceItems(data.items, s.name, 'max-requests')[0];
  const cap =
    item && item.kind === 'int' && typeof item.value === 'number'
      ? item.value
      : s.maxRequestsPerDay;
  return cap === undefined ? undefined : quotaView('今日请求', s.requestsToday ?? 0, cap);
}

/** 「{n} 个监听任务正在使用此服务」；0 个「无监听任务使用此服务」；接口没给这个数时没有这一节 */
export function monitorLine(n: number | undefined): string | undefined {
  if (n === undefined) return undefined;
  return n > 0 ? `${n} 个监听任务正在使用此服务` : '无监听任务使用此服务';
}

/** 停用先过确认框：有监听任务正在使用（接口给的数大于 0）时才弹 */
export const stopNeedsConfirm = (s: SettingsService): boolean => (s.monitorTasks ?? 0) > 0;

/** 停用确认框的字 */
export function stopText(s: SettingsService): { title: string; description: string } {
  return {
    title: `停用${s.title}？`,
    description: `${s.monitorTasks ?? 0} 个监听任务正在使用此服务，停用期间按执行失败处理。`,
  };
}

/** 设置项给人看的字段：名称、说明、单位、步长、插件报的一行状态（插件的项接口里都带着） */
export function fieldOfItem(item: SettingItem): {
  name: string;
  label: string;
  desc?: string;
  unit?: string;
  step?: number;
  status?: string;
} {
  return {
    name: item.name,
    label: item.title ?? item.name,
    ...(item.desc ? { desc: item.desc } : {}),
    ...(item.unit ? { unit: item.unit } : {}),
    ...(item.step !== undefined ? { step: item.step } : {}),
    ...(item.status ? { status: item.status } : {}),
  };
}
