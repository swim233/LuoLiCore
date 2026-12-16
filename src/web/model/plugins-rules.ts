import type {
  SettingItem,
  SettingsKept,
  SettingsPlugin,
  SettingsPluginStatus,
  SettingsService,
  SettingsToolGroup,
} from '../../server/types';

/* 「工具与服务」里「插件」一节的纯逻辑（ADR-0030）：插件的状态怎么写、开关开没开能不能拨、卸载要不要先确认、
   设置文件里留着的设置怎么写。不碰界面和网络；状态与操作在 plugins.ts，界面在 widgets/settings/Plugins.tsx。
   一切照接口给的画：不认具体的插件名、服务名、工具名。 */

/** 插件给人看的名称：Config 顶层写了名称用它，没写时用插件名 */
export const pluginTitle = (p: Pick<SettingsPlugin, 'name' | 'title'>): string => p.title ?? p.name;

/** 来源 */
export const sourceText = (source: SettingsPlugin['source']): string =>
  source === 'repo' ? '仓库' : '数据目录';

/** 「已安装」那一项的值：没有这一项（加载失败的）、不是开关时是 undefined */
function installedValue(
  items: Readonly<Record<string, SettingItem>>,
  p: Pick<SettingsPlugin, 'installedSetting'>,
): boolean | undefined {
  const item = p.installedSetting ? items[p.installedSetting] : undefined;
  return item && item.kind === 'switch' && typeof item.value === 'boolean' ? item.value : undefined;
}

/** 这一刻本页对这个插件的操作：want 是正在送的「已安装」的新值 */
export interface PluginLocal {
  want?: boolean;
}

export interface PluginStatusView {
  /** 开关显示成开 */
  on: boolean;
  /** 开关不能拨（加载失败的：代码没载入，拨了也装不上） */
  locked: boolean;
  /** 右边写的状态；运行中不写 */
  text?: string;
  /** 前面带警示的点（失败的） */
  warn?: boolean;
  /** 前面带转圈（正在安装、正在送） */
  spin?: boolean;
}

const STATUS_TEXT: Record<SettingsPluginStatus, string | undefined> = {
  running: undefined,
  installing: '安装中',
  'not-installed': '未安装',
  'load-failed': '加载失败',
  'install-failed': '安装失败',
};

/**
 * 一个插件的状态和开关：
 * - 本页正在送「已安装」：开关先显示成新的值；打开时写「安装中」、转圈，关掉时只转圈；
 * - 加载失败：开关显示关、不能拨，有警示的点；
 * - 安装失败：开关是开（「已安装」开着，装不上），有警示的点；
 * - 安装中、未安装、运行中：开关照「已安装」那一项的值，状态只在不寻常时写
 */
export function pluginStatus(
  p: SettingsPlugin,
  items: Readonly<Record<string, SettingItem>>,
  local: PluginLocal = {},
): PluginStatusView {
  if (p.status === 'load-failed') {
    return { on: false, locked: true, text: STATUS_TEXT['load-failed'], warn: true };
  }
  const locked = p.installedSetting === undefined;
  if (local.want !== undefined) {
    return local.want
      ? { on: true, locked, text: STATUS_TEXT.installing, spin: true }
      : { on: false, locked, spin: true };
  }
  // 安装中（正在安装、重新安装、重新加载）一定是「已安装」开着的：别的窗口刚拨开时，事件里这一项的值可能还没到
  const on = p.status === 'installing' || (installedValue(items, p) ?? p.status === 'running');
  const text = STATUS_TEXT[p.status];
  return {
    on,
    locked,
    ...(text ? { text } : {}),
    ...(p.status === 'install-failed' ? { warn: true } : {}),
    ...(p.status === 'installing' ? { spin: true } : {}),
  };
}

/** 失败的原因：这一页刚才拨开关没装上的（核心服务回的）优先，其次是清单里的；运行中的没有 */
export function pluginReason(p: SettingsPlugin, failed: string | undefined): string | undefined {
  if (p.status === 'running') return undefined;
  return failed ?? p.reason;
}

/** 中栏的行上写的原因：只有这一页刚才拨开关没装上的（对这次操作的回应）；清单里的失败原因只在右栏 */
export function rowFailure(p: SettingsPlugin, failed: string | undefined): string | undefined {
  return p.status === 'running' ? undefined : failed;
}

/** 插件是不是在运行（右栏才列得出它注册的东西） */
export const isRunning = (p: SettingsPlugin): boolean => p.status === 'running';

/** 加载失败的插件的代码没载入：没有名称、说明、设置项，也不能装 */
export const loadFailed = (p: SettingsPlugin): boolean => p.status === 'load-failed';

/* ---------- 卸载 ---------- */

/** 此插件注册的服务（清单里给的名字，在服务的清单里找；没有名字时按服务所属的插件找） */
export function pluginServices(
  p: SettingsPlugin,
  services: readonly SettingsService[],
): SettingsService[] {
  const names = p.registered?.services;
  return services.filter((s) => (names ? names.includes(s.name) : s.plugin === p.name));
}

/** 正在使用它的服务的监听任务有几个（接口没给这个数的当 0） */
export const monitorsUsing = (services: readonly SettingsService[]): number =>
  services.reduce((n, s) => n + (s.monitorTasks ?? 0), 0);

/** 卸载先过确认框：它的服务有监听任务正在使用 */
export const uninstallNeedsConfirm = (
  p: SettingsPlugin,
  services: readonly SettingsService[],
): boolean => monitorsUsing(pluginServices(p, services)) > 0;

/** 卸载确认框的字 */
export function uninstallText(
  p: SettingsPlugin,
  services: readonly SettingsService[],
): { title: string; description: string } {
  return {
    title: `卸载${pluginTitle(p)}？`,
    description: `${monitorsUsing(pluginServices(p, services))} 个监听任务正在使用此插件的服务，卸载期间按执行失败处理。`,
  };
}

/* ---------- 此插件注册的东西 ---------- */

/** 一个工具所在的组（点了跳过去）：接口的组里写着工具名 */
export const groupOfTool = (
  groups: readonly SettingsToolGroup[],
  tool: string,
): SettingsToolGroup | undefined => groups.find((g) => g.tools.includes(tool));

/** 运行中的插件注册着的东西（接口的 registered） */
export type Registered = NonNullable<SettingsPlugin['registered']>;

/**
 * 记下运行中的插件此刻注册着的东西。运行中的插件改了参数、凭据会重新安装，「安装中」的几秒里接口不给 registered，
 * 右栏照记下的画，免得整块消失又回来；运行中的换新的，别的状态（未安装、安装失败、加载失败）和清单里没有的去掉，
 * 这样重新装上时不会拿到更早一次运行的东西。没有变化时原样返回（调用方用 === 判断要不要更新）
 */
export function rememberRegistered(
  prev: Readonly<Record<string, Registered>>,
  plugins: readonly SettingsPlugin[],
): Record<string, Registered> {
  const next: Record<string, Registered> = {};
  for (const p of plugins) {
    if (p.registered) next[p.id] = p.registered;
    else if (p.status === 'installing' && prev[p.id]) next[p.id] = prev[p.id];
  }
  const keys = Object.keys(next);
  const same =
    keys.length === Object.keys(prev).length &&
    keys.every((id) => prev[id] && JSON.stringify(prev[id]) === JSON.stringify(next[id]));
  return same ? (prev as Record<string, Registered>) : next;
}

/** 右栏里画的注册的东西：运行中的是此刻的；重新安装的几秒里照记下的（没有记下的就没有） */
export const shownRegistered = (
  p: SettingsPlugin,
  remembered: Registered | undefined,
): Registered | undefined => p.registered ?? (p.status === 'installing' ? remembered : undefined);

/**
 * 没在运行的插件右栏里的那一句（加载失败的不写：它装不上，这句话没有意义；重新安装中、右栏还画着上一次的东西的也不写）
 */
export function registeredNote(p: SettingsPlugin, remembered?: Registered): string | undefined {
  if (isRunning(p) || loadFailed(p) || shownRegistered(p, remembered)) return undefined;
  return '安装后才能看到此插件注册的工具、服务与指令。';
}

/** 一项凭据属于哪个服务（出现在哪个服务的 env 里）；插件自己的、没有服务要的没有 */
const serviceOf = (item: SettingItem): string | undefined =>
  item.owner && 'service' in item.owner ? item.owner.service : undefined;

/**
 * 插件的凭据、设置项（接口给的名字，在各项里找；找不到的跳过）：
 * - plain：凭据里不属于哪个服务的（如在线搜索的 key），行为同工具组的右栏，保存、清除马上送；
 * - byService：属于某个服务的凭据，一个服务一份，照声明的次序，行为同服务的右栏，是草稿；
 * - params：设置项，改一项存一项。
 * 没在运行的插件还没注册服务，它的凭据都算 plain，装上以后才分出哪些是服务的
 */
export function pluginItems(
  p: SettingsPlugin,
  items: Readonly<Record<string, SettingItem>>,
): {
  plain: SettingItem[];
  byService: Array<{ service: string; items: SettingItem[] }>;
  params: SettingItem[];
} {
  const all = p.settings.flatMap((name) => (items[name] ? [items[name]] : []));
  const credentials = all.filter((i) => i.owner?.role === 'credential');
  const byService = new Map<string, SettingItem[]>();
  for (const i of credentials) {
    const service = serviceOf(i);
    if (service) byService.set(service, [...(byService.get(service) ?? []), i]);
  }
  return {
    plain: credentials.filter((i) => !serviceOf(i)),
    byService: [...byService].map(([service, list]) => ({ service, items: list })),
    params: all.filter((i) => i.owner?.role === 'setting'),
  };
}

/** 服务的凭据一节的标题：只有一节凭据时是「凭据」，有别的凭据一节（插件自己的、别的服务的）时写「{服务名称}的凭据」 */
export const serviceCredsTitle = (alone: boolean, serviceTitle: string): string =>
  alone ? '凭据' : `${serviceTitle}的凭据`;

/* ---------- 设置文件中保留的设置 ---------- */

export const KEPT_TITLE = '设置文件中保留的设置';

/** 右栏上面的说明 */
export const KEPT_NOTE =
  '以下设置所属的插件不存在、加载失败或未定义此项，原样保留在设置文件中，不生效；插件之后定义了此项时继续使用。';

/** 为什么留着 */
export const KEPT_REASON: Record<SettingsKept['reason'], string> = {
  missing: '插件不存在',
  'load-failed': '插件加载失败',
  undefined: '插件未定义此项',
  unclaimed: '无法归入插件',
};

/** 留着的设置一共几项（各处的键数相加） */
export const keptTotal = (kept: readonly SettingsKept[]): number =>
  kept.reduce((n, k) => n + k.keys.length, 0);

/** 这一处的名字：块名；最外层的没有块名 */
export const keptName = (k: SettingsKept): string => k.block ?? '最外层';

/** 这一处在页面里的标记（块名；最外层的没有块名，用一个设置文件里不会出现的键） */
export const keptId = (k: SettingsKept): string => k.block ?? '*';

/** 删除这一处时送的请求：最外层的不写块名 */
export const keptRequest = (k: SettingsKept): { block?: string } =>
  k.block === undefined ? {} : { block: k.block };

/** 删除的确认框的字 */
export function forgetText(k: SettingsKept): { title: string; description: string } {
  return {
    title: k.block === undefined ? '删除最外层保留的设置？' : `删除 ${k.block} 保留的设置？`,
    description: `将从设置文件中删除 ${k.keys.length} 项设置，删除后无法恢复，之后这些项使用默认值。`,
  };
}
