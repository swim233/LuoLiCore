import type { SettingItem } from '../../server/types';

/* 设置里「看哪个分组、点开了谁」的纯逻辑：换分组清掉点开的、点开的项不在了要退回来。
   不碰界面；状态在 settings-nav.ts。只留在页面的状态里，不进浏览器的存储。 */

/**
 * 点开的一项，进到第二层：一份提示词、Telegram 的一个白名单、「工具与服务」里的一组工具（组的 id）、一个服务（服务名）、
 * 一个插件（插件清单里的 id，如 repo/fetch）、设置文件里留着的设置（只有一处）、「模型」里的一个来源、「新来源」表单。
 * 「日志」里的一行例外：在原处展开，不进第二层
 */
export type Sel =
  | { t: 'prompt'; id: string }
  | { t: 'tg'; name: string }
  | { t: 'tool'; id: string }
  | { t: 'service'; name: string }
  | { t: 'plugin'; id: string }
  | { t: 'kept' }
  | { t: 'source'; id: string }
  | { t: 'source-new' }
  /** 日志里的一行，at 是它在日志文件里的位置 */
  | { t: 'log'; at: number };

/** 「工具与服务」的三个分页 */
export type ToolTab = 'plugins' | 'tools' | 'services';

export interface NavState {
  /** 上次看的分组；没看过是 undefined */
  group: string | undefined;
  /** 点开的；null 是停在分组的列表 */
  sel: Sel | null;
  tab: ToolTab;
}

/** 点开的这一项在哪个分页里：从插件的详情跳到它的工具，退回来时停在「工具」 */
export function tabOf(sel: Sel, tab: ToolTab): ToolTab {
  switch (sel.t) {
    case 'plugin':
    case 'kept':
      return 'plugins';
    case 'tool':
      return 'tools';
    case 'service':
      return 'services';
    default:
      return tab;
  }
}

/** 进到第二层的 */
export const isDeep = (sel: Sel | null): sel is Sel => sel !== null && sel.t !== 'log';

export function selKey(sel: Sel): string {
  switch (sel.t) {
    case 'kept':
    case 'source-new':
      return sel.t;
    case 'log':
      return `log:${sel.at}`;
    case 'tg':
    case 'service':
      return `${sel.t}:${sel.name}`;
    default:
      return `${sel.t}:${sel.id}`;
  }
}

export const sameSel = (a: Sel | null, b: Sel | null): boolean =>
  a === b || (a !== null && b !== null && selKey(a) === selKey(b));

/** 看某个分组：换了分组就清掉选中；还是同一个分组时选中的留着 */
export function viewGroupState(s: NavState, id: string): NavState {
  return s.group === id ? s : { ...s, group: id, sel: null };
}

/** 点日志的一行：展开着就收起，否则换成它 */
export function toggleSel(cur: Sel | null, next: Sel): Sel | null {
  return sameSel(cur, next) ? null : next;
}

/** 判断选中的项还在不在要用的几样东西（读到了才判断：没读到时不能说「不在了」） */
export interface SelContext {
  settingsReady: boolean;
  items: Readonly<Record<string, SettingItem>>;
  promptsReady: boolean;
  promptIds: readonly string[];
  /** 工具的组的 id、服务名 */
  toolGroups: readonly string[];
  services: readonly string[];
  /** 插件清单里的 id、设置文件里留着的设置有几处 */
  plugins: readonly string[];
  keptCount: number;
  /** 模型来源的 id */
  sources: readonly string[];
}

/** 第二层要用的数据读到了没有：没读到（还在读、被清空）时先停在列表，读到以后点开的项还在就照旧进去 */
export function selReady(sel: Sel, c: Pick<SelContext, 'settingsReady' | 'promptsReady'>): boolean {
  return sel.t === 'log' || (sel.t === 'prompt' ? c.promptsReady : c.settingsReady);
}

/** 点开的那一项不在了（核心服务没给这一项、提示词的 id 没了）：要退回列表 */
export function selGone(sel: Sel, c: SelContext): boolean {
  switch (sel.t) {
    case 'prompt':
      return c.promptsReady && !c.promptIds.includes(sel.id);
    case 'tg':
      return c.settingsReady && !c.items[sel.name];
    case 'tool':
      return c.settingsReady && !c.toolGroups.includes(sel.id);
    case 'service':
      return c.settingsReady && !c.services.includes(sel.name);
    case 'plugin':
      return c.settingsReady && !c.plugins.includes(sel.id);
    case 'kept':
      return c.settingsReady && c.keptCount === 0;
    case 'source':
      return c.settingsReady && !c.sources.includes(sel.id);
    case 'source-new':
    case 'log':
      return false;
  }
}

/**
 * 点左上角的「设置」进哪个分组：有草稿的第一个分组（order 是分组在左边的先后）；没有草稿时进上次看的分组，
 * 上次看的是「外观」（本地设置）或没看过时进「模型」
 */
export function entryTarget(
  order: readonly string[],
  drafts: Readonly<Record<string, number>>,
  last: string | undefined,
): string {
  const first = order.find((id) => (drafts[id] ?? 0) > 0);
  if (first) return first;
  return last && last !== 'appearance' ? last : 'model';
}
