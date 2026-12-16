import type { SettingItem, StartupItem } from '../../server/types';

/* 全屏设置里「看哪个分组、右栏选中了谁」的纯逻辑：换分组清掉选中、再点一次已选中的名称关右栏、选中的项不在了。
   不碰界面；状态在 settings-nav.ts。选中的只留在页面的状态里，不进浏览器的存储。 */

/**
 * 右栏里选中的项：提示词（主栏换成编辑器，右栏是它的「关于此项」）、Telegram 里点开才能改的四项、普通项的「关于此项」（「外观」的是 ap: 加键）、
 * 「工具与服务」里的一组工具（组的 id）、一个服务（服务名）、一个插件（插件清单里的 id，如 repo/fetch）、设置文件里留着的设置（只有一处）
 */
export type Sel =
  | { t: 'prompt'; id: string }
  | { t: 'tg'; name: string }
  | { t: 'about'; name: string }
  | { t: 'tool'; id: string }
  | { t: 'service'; name: string }
  | { t: 'plugin'; id: string }
  | { t: 'kept' };

export interface NavState {
  /** 上次看的分组；没看过是 undefined */
  group: string | undefined;
  /** 右栏选中的；没有选中时右栏不出现 */
  sel: Sel | null;
}

export const selKey = (sel: Sel): string =>
  sel.t === 'kept'
    ? 'kept'
    : `${sel.t}:${sel.t === 'prompt' || sel.t === 'tool' || sel.t === 'plugin' ? sel.id : sel.name}`;

export const sameSel = (a: Sel | null, b: Sel | null): boolean =>
  a === b || (a !== null && b !== null && selKey(a) === selKey(b));

/** 看某个分组：换了分组就清掉选中；还是同一个分组（从桌面卡片再进来）时选中的留着 */
export function viewGroupState(s: NavState, id: string): NavState {
  return s.group === id ? s : { group: id, sel: null };
}

/** 点一行的名称：点的正是选中的那一项就关右栏，否则换成它 */
export function toggleSel(cur: Sel | null, next: Sel): Sel | null {
  return sameSel(cur, next) ? null : next;
}

/** 判断选中的项还在不在要用的几样东西（读到了才判断：没读到时不能说「不在了」） */
export interface SelContext {
  settingsReady: boolean;
  items: Readonly<Record<string, SettingItem>>;
  startup: readonly StartupItem[];
  promptsReady: boolean;
  promptIds: readonly string[];
  /** 工具的组的 id、服务名（「工具与服务」里选中的） */
  toolGroups: readonly string[];
  services: readonly string[];
  /** 插件清单里的 id（「工具与服务」里选中的插件）、设置文件里留着的设置有几处 */
  plugins: readonly string[];
  keptCount: number;
  /** 「外观」里各项的键 */
  appearanceKeys: readonly string[];
}

/** 右栏要用的数据读到了没有：没读到（还在读、被清空）时右栏先不显示，读到以后选中的项还在就照旧显示。「外观」的项存在浏览器里，不看这个 */
export function selReady(sel: Sel, c: Pick<SelContext, 'settingsReady' | 'promptsReady'>): boolean {
  if (sel.t === 'prompt') return c.promptsReady;
  if (sel.t === 'about' && sel.name.startsWith(AP)) return true;
  return c.settingsReady;
}

/** 选中的那一项不在了（核心服务没给这一项、提示词的 id 没了）：右栏要关 */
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
    case 'about':
      if (sel.name.startsWith(AP)) return !c.appearanceKeys.includes(sel.name.slice(AP.length));
      return c.settingsReady && !c.items[sel.name] && !c.startup.some((x) => x.name === sel.name);
  }
}

/** 「外观」里的项在 Sel.name 里的前缀（它们存在浏览器里，没有设置的名字） */
export const AP = 'ap:';

/**
 * 点顶栏的「设置」进哪个分组：有草稿的第一个分组（order 是分组在左边的先后）；没有草稿时进上次看的分组，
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
