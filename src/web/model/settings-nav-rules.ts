import type { SettingItem } from '../../server/types';

/* 全屏设置里「看哪个分组、右栏选中了谁」的纯逻辑：换分组清掉选中、再点一次已选中的名称关右栏、选中的项不在了。
   不碰界面；状态在 settings-nav.ts。选中的只留在页面的状态里，不进浏览器的存储。 */

/**
 * 右栏里选中的项：提示词（主栏换成编辑器，右栏是它的说明和变量）、Telegram 里点开才能改的几项、
 * 「工具与服务」里的一组工具（组的 id）、一个服务（服务名）、一个插件（插件清单里的 id，如 repo/fetch）、设置文件里留着的设置（只有一处）、
 * 「日志」里的一行、「模型」里的一个来源、「新来源」表单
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
  /** 日志里的一行：内容跟着带上，换了筛选、重新取以后详情照旧 */
  | { t: 'log'; at: number; line: string };

export interface NavState {
  /** 上次看的分组；没看过是 undefined */
  group: string | undefined;
  /** 右栏选中的；没有选中时右栏不出现 */
  sel: Sel | null;
}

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
  promptsReady: boolean;
  promptIds: readonly string[];
  /** 工具的组的 id、服务名（「工具与服务」里选中的） */
  toolGroups: readonly string[];
  services: readonly string[];
  /** 插件清单里的 id（「工具与服务」里选中的插件）、设置文件里留着的设置有几处 */
  plugins: readonly string[];
  keptCount: number;
  /** 模型来源的 id */
  sources: readonly string[];
}

/** 右栏要用的数据读到了没有：没读到（还在读、被清空）时右栏先不显示，读到以后选中的项还在就照旧显示 */
export function selReady(sel: Sel, c: Pick<SelContext, 'settingsReady' | 'promptsReady'>): boolean {
  return sel.t === 'log' || (sel.t === 'prompt' ? c.promptsReady : c.settingsReady);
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
    case 'source':
      return c.settingsReady && !c.sources.includes(sel.id);
    case 'source-new':
    case 'log':
      return false;
  }
}

/** 分组里判断「有没有能点的行」用得到的那一部分定义 */
interface PickGroup {
  /** 整个分组是自己的版面（提示词、工具与服务的列表，运行信息的只读几节） */
  custom?: string;
  /** 一节节的行；每个字段只看名字 */
  sections: readonly { kind?: string; fields: readonly { name: string }[] }[];
}

/** 自己有版面的分组里，行能点的版面（运行信息是只读的几节，没有能点的行） */
const PICKABLE_LAYOUTS: readonly string[] = ['prompts', 'tools'];

/**
 * 分组的主栏里有没有名称能点（带箭头、点了在右栏看详情）的行：自己有版面的看版面是哪一种；一节节的行里看有没有 picks 里的字段
 * （Telegram 的白名单那样点开才能改的），或有模型来源那一节。没有的分组，右栏没有选中时不写提示
 */
export function groupHasPick(g: PickGroup, picks: ReadonlySet<string>): boolean {
  if (g.custom !== undefined) return PICKABLE_LAYOUTS.includes(g.custom);
  return g.sections.some(
    (sec) => sec.kind === 'sources' || sec.fields.some((f) => picks.has(f.name)),
  );
}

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
