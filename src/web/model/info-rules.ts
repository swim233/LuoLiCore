import { fmtTime, pad2 } from '@luoli/ui/util';
import type { SettingsService, SettingsTool, StartupItem } from '../../server/types';

/* 「工具与服务」「运行信息」两个只读分组的纯逻辑：工具分组成行、服务的几行字、运行了多久、Telegram 那一行、启动项的表。
   不碰界面和网络；界面在 widgets/settings/Info.tsx。字照 .grill/settings/copy-final.json，定稿里没有的见第 9 步的回报。 */

/* ---------- 标记 ---------- */

/** 工具、服务右边的标记：装上了；缺环境变量没装上（vars 是缺的变量名）；接口里没有（一个服务都没装上时，要有服务才有的工具不列）；
    开关关着（记忆：设置里的 LUOLI_MEMORY 关着时这一组不给模型） */
export type Mark =
  | { kind: 'installed' }
  | { kind: 'missing'; vars: string[] }
  | { kind: 'absent' }
  | { kind: 'off' };

export function markText(mark: Mark): string {
  switch (mark.kind) {
    case 'installed':
      return '已安装';
    case 'missing':
      return mark.vars.length ? `未安装：缺少 ${mark.vars.join('、')}` : '未安装';
    case 'absent':
      return '未安装';
    case 'off':
      return '已关闭';
  }
}

/* ---------- 工具 ---------- */

/** 面板里写的一组工具（名称、说明在 schema.ts）：tools 是这一组里各个工具的名字；plugin 是接口里一个都没有时用的来源 */
export interface ToolGroupDef {
  name: string;
  tools: string[];
  desc: string;
  plugin?: string;
  /** 要有服务才有的工具：接口里没有时小字后面接「 · 请至少安装一个服务」 */
  needsService?: boolean;
  /** 这一组由哪一项开关管（设置的名字，如 LUOLI_MEMORY）：开关关着时标记写「已关闭」，不管装没装上 */
  switch?: string;
}

export interface ToolRow {
  key: string;
  name: string;
  tools: string[];
  desc?: string;
  /** 下面的小字：「插件 {名字}」或「核心服务」 */
  from: string;
  mark: Mark;
  /** 小字后面要不要接「 · 请至少安装一个服务」 */
  needs: boolean;
}

export const fromText = (plugin?: string): string => (plugin ? `插件 ${plugin}` : '核心服务');

const unique = (xs: string[]) => [...new Set(xs)];

function markOf(found: SettingsTool[]): Mark {
  if (!found.length) return { kind: 'absent' };
  const bad = found.filter((t) => !t.installed);
  if (!bad.length) return { kind: 'installed' };
  return { kind: 'missing', vars: unique(bad.flatMap((t) => t.missing ?? [])) };
}

/**
 * 工具的行：先是面板里写的几组（照 groups 的次序），一组里的工具都装上了是「已安装」，有没装上的写缺的变量，接口里一个都没有写「未安装」；
 * 组的开关（switch）关着时写「已关闭」（enabled 说某一项开关开着没有，不给时都算开着）；
 * 接口里有、几组里没有的工具（以后新加的插件的）各占一行，名称就是工具的名字，没有说明，次序照接口
 */
export function toolRows(
  all: readonly SettingsTool[],
  groups: readonly ToolGroupDef[],
  enabled: (setting: string) => boolean = () => true,
): ToolRow[] {
  // 核心服务从 ADR-0023 起也列出因为一个服务都没安装而没有的工具（带 needsService）；这里照旧当它们不在，
  // 那一组照旧写「未安装」、接「请至少安装一个服务」
  const api = all.filter((t) => !t.needsService);
  const known = new Set(groups.flatMap((g) => g.tools));
  const rows: ToolRow[] = groups.map((g) => {
    const found = api.filter((t) => g.tools.includes(t.name));
    const mark: Mark = g.switch && !enabled(g.switch) ? { kind: 'off' } : markOf(found);
    return {
      key: g.name,
      name: g.name,
      tools: g.tools,
      desc: g.desc,
      from: fromText(found.find((t) => t.plugin)?.plugin ?? g.plugin),
      mark,
      needs: mark.kind === 'absent' && !!g.needsService,
    };
  });
  for (const t of api) {
    if (known.has(t.name)) continue;
    rows.push({
      key: t.name,
      name: t.name,
      tools: [],
      from: fromText(t.plugin),
      mark: markOf([t]),
      needs: false,
    });
  }
  return rows;
}

/* ---------- 服务 ---------- */

export interface ServiceView {
  name: string;
  title: string;
  summary: string;
  mark: Mark;
  /** 小字：「插件 qweather · 6 个接口 · 监听最短间隔 5 分钟」 */
  meta: string;
  /** 装上的才有：今日请求、每日上限 */
  usage?: { used: number; cap: number };
  /** 「凭据」那一行的值；没有声明环境变量的不写这一行 */
  creds?: string;
}

/** 监听最短间隔：整分钟写分钟，不是整分钟写秒 */
export function intervalText(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`;
}

export function serviceView(s: SettingsService): ServiceView {
  const unset = s.env.filter((e) => !e.set).length;
  return {
    name: s.name,
    title: s.title,
    summary: s.summary,
    mark: s.installed ? { kind: 'installed' } : { kind: 'missing', vars: s.missing ?? [] },
    meta: `插件 ${s.plugin} · ${s.endpoints} 个接口 · 监听最短间隔 ${intervalText(s.minIntervalSeconds)}`,
    ...(s.installed && s.maxRequestsPerDay !== undefined
      ? { usage: { used: s.requestsToday ?? 0, cap: s.maxRequestsPerDay } }
      : {}),
    ...(s.env.length
      ? {
          creds: `${s.env.length} 项，${
            unset === 0 ? '均已设置' : unset === s.env.length ? '均未设置' : `${unset} 项未设置`
          }`,
        }
      : {}),
  };
}

/* ---------- 运行信息 ---------- */

/** 运行了多久（毫秒）：几天几小时、几小时几分钟、几分钟、不到 1 分钟；零的那一段不写（「3 天」「2 小时」） */
export function uptimeText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d > 0) return h > 0 ? `${d} 天 ${h} 小时` : `${d} 天`;
  if (h > 0) return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  if (m > 0) return `${m} 分钟`;
  return '不到 1 分钟';
}

/** 本机时区的 YYYY-MM-DD HH:mm */
export function dateTimeText(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${fmtTime(ms)}`;
}

/** 「状态」那一行的值：连不上核心服务时写「连接中断」（不带时长，上次的状态不能当现在的）；启动时间还不知道时只写「运行中」 */
export function stateText(startedAt: number | null, now: number, down = false): string {
  if (down) return '连接中断';
  return startedAt === null ? '运行中' : `运行中 · 已运行 ${uptimeText(now - startedAt)}`;
}

/** 「Telegram」那一行：没启动；启动了连不上（知道上次在线的时间时带上）；连上了（知道用户名时带上） */
export function telegramLine(t: {
  enabled: boolean;
  online: boolean;
  username?: string;
  lastOnlineAt: number | null;
}): { tone: 'ok' | undefined; text: string } {
  if (!t.enabled) return { tone: undefined, text: '未启动' };
  if (!t.online) {
    return {
      tone: undefined,
      text: t.lastOnlineAt ? `离线 · 上次在线 ${fmtTime(t.lastOnlineAt)}` : '离线',
    };
  }
  return { tone: 'ok', text: t.username ? `已连接 · @${t.username}` : '已连接' };
}

/* ---------- 启动项 ---------- */

/** 不在启动项那张表里的：Bot token（在「Telegram」里）、设置文件（在「核心服务」里） */
export const SETTINGS_FILE = 'LUOLI_SETTINGS_FILE';
const NOT_IN_TABLE = new Set(['LUOLI_TELEGRAM_TOKEN', SETTINGS_FILE]);

export interface StartupRow {
  name: string;
  label: string;
  value: string;
}

/** 启动项那张表：照接口的次序，名目照 labels，没有名目的写环境变量名 */
export function startupRows(
  startup: readonly StartupItem[],
  labels: Readonly<Record<string, string>>,
): StartupRow[] {
  return startup
    .filter((x) => !NOT_IN_TABLE.has(x.name))
    .map((x) => ({
      name: x.name,
      label: labels[x.name] ?? x.name,
      value: 'value' in x ? x.value : x.set ? '已设置' : '未设置',
    }));
}

/** 设置文件的路径（「核心服务」里「面板的设置」那一行）；接口没给时是 undefined */
export function settingsFilePath(startup: readonly StartupItem[]): string | undefined {
  const x = startup.find((s) => s.name === SETTINGS_FILE);
  return x && 'value' in x ? x.value : undefined;
}
