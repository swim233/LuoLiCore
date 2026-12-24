import type {
  HistoryStatusResponse,
  SettingItem,
  SettingProblemItem,
  SettingValue,
} from '../../server/types';
import { draftValue, pruneDrafts, textDrafted } from './draft-rules';
import type { Problem } from './settings-rules';

/* 「历史消息」一组的语义检索五项（向量服务：接口地址、模型、API key、查询前缀、文档前缀）的纯逻辑：哪几项算草稿、应用和测试连接各送什么、
   核心服务回 400 时换成什么字、两个前缀的「默认」「不加前缀」、测试连接的结果和状态一行的字。不碰界面和网络；状态与操作在 history.ts，
   界面在 widgets/settings/History.tsx。做法同模型来源接口的草稿（sources-rules.ts）：改了的先是草稿，「应用」时五项一起送、一起成败。
   字是用户审过的（.grill/history-search/final.md「面板上的字」，第 5 步新写的在 .handoff/history-search/step-5/strings.md）。 */

export const EMB_URL = 'LUOLI_EMBEDDING_BASE_URL';
export const EMB_MODEL = 'LUOLI_EMBEDDING_MODEL';
export const EMB_KEY = 'LUOLI_EMBEDDING_API_KEY';
export const EMB_QUERY_PREFIX = 'LUOLI_EMBEDDING_QUERY_PREFIX';
export const EMB_DOC_PREFIX = 'LUOLI_EMBEDDING_DOCUMENT_PREFIX';

/** 五项，照界面上的次序 */
export const HISTORY_NAMES = [
  EMB_URL,
  EMB_MODEL,
  EMB_KEY,
  EMB_QUERY_PREFIX,
  EMB_DOC_PREFIX,
] as const;
export type HistoryName = (typeof HISTORY_NAMES)[number];
/** 两个前缀：值是默认的、空的（不加前缀）、自己写的三种 */
export type PrefixName = typeof EMB_QUERY_PREFIX | typeof EMB_DOC_PREFIX;
export const isPrefix = (name: HistoryName): name is PrefixName =>
  name === EMB_QUERY_PREFIX || name === EMB_DOC_PREFIX;
/** 测试连接只收这三项（前缀不收：测试连接不加前缀） */
const TESTABLE = [EMB_URL, EMB_MODEL, EMB_KEY] as const;

/**
 * 五项里改过、还没应用的：文字项是输入框里此刻的字；API key 是粘贴的新值，null 是「应用后清除」（键在就是替换的输入框开着，
 * 值可能还是空的）。「恢复默认」就是把前缀的草稿写成默认的字。键在，不一定算草稿：和存着的一样（改回去了）、密钥的输入框是空的，都不算
 */
export type HistoryDrafts = {
  [EMB_URL]?: string;
  [EMB_MODEL]?: string;
  [EMB_KEY]?: string | null;
  [EMB_QUERY_PREFIX]?: string;
  [EMB_DOC_PREFIX]?: string;
};

type Items = Readonly<Record<string, SettingItem>>;

/** 存着的文字项的值（核心服务读出来的；没填的没有值，当空） */
export function storedText(item: SettingItem | undefined): string {
  return item && item.kind !== 'secret' && typeof item.value === 'string' ? item.value : '';
}

/** 前缀的默认值（接口给的） */
export function defaultPrefix(item: SettingItem | undefined): string {
  return item && item.kind !== 'secret' && typeof item.default === 'string' ? item.default : '';
}

/** 密钥有没有设置 */
export const keyIsSet = (item: SettingItem | undefined): boolean =>
  item?.kind === 'secret' && item.set;

/** 这一项算不算草稿：文字项整理（去掉首尾空白）以后和存着的不一样（清空也算：地址、模型清空是不启用，前缀清空是不加前缀）；密钥是要清除，或者粘贴了不是空的新值 */
export function isHistoryDraft(name: HistoryName, drafts: HistoryDrafts, items: Items): boolean {
  if (!(name in drafts)) return false;
  const v = drafts[name];
  if (name === EMB_KEY) return v === null || (typeof v === 'string' && v.trim() !== '');
  return textDrafted(v, storedText(items[name]));
}

/** 算草稿的那几项，照界面上的次序。核心服务没有这一项（版本旧）的不算 */
export function historyDrafted(drafts: HistoryDrafts, items: Items): HistoryName[] {
  return HISTORY_NAMES.filter((name) => name in items && isHistoryDraft(name, drafts, items));
}

/**
 * 应用时送什么（设置的名字 → 值），和 PATCH 的写法一致：文字去掉首尾空白，清空送空字符串（地址、模型是不启用，前缀是不加前缀），
 * API key 清除送空字符串。前缀写成了默认的字、而且去掉设置文件里的值以后正好也是默认的（没有被环境变量盖着）时送 null（恢复默认），
 * 不在设置文件里留一份和默认一样的
 */
export function historyValues(
  drafts: HistoryDrafts,
  items: Items,
): Record<string, SettingValue | null> {
  const values: Record<string, SettingValue | null> = {};
  for (const name of historyDrafted(drafts, items)) {
    const t = draftValue(drafts[name]);
    const item = items[name];
    if (isPrefix(name) && t === defaultPrefix(item)) {
      const back = item && item.kind !== 'secret' ? item.fallback : undefined;
      values[name] = back?.value === t ? null : t;
    } else values[name] = t;
  }
  return values;
}

/** 测试连接送什么：有草稿的项里属于地址、模型、API key 的（没改的用当前的，由核心服务补），不保存 */
export function historyTestValues(
  drafts: HistoryDrafts,
  items: Items,
): Record<string, SettingValue> {
  const values: Record<string, SettingValue> = {};
  for (const name of historyDrafted(drafts, items)) {
    if (!(TESTABLE as readonly string[]).includes(name)) continue;
    values[name] = draftValue(drafts[name]);
  }
  return values;
}

/** 草稿和存着的值一样（整理以后）的键可以去掉，免得盖住以后别处改了的存着的值。focused：正在输入的那项不去。密钥的键在就是输入框开着或要清除，不动它 */
export function pruneHistoryDrafts(
  drafts: HistoryDrafts,
  items: Items,
  focused: string | null,
): HistoryDrafts {
  return pruneDrafts(
    drafts,
    (name) => name === focused || name === EMB_KEY || isHistoryDraft(name, drafts, items),
  );
}

/** 送之前自己先查的：地址填了就须是合法的 http、https 地址（不填是不启用，合规）。v 是输入框里的字 */
export function checkHistoryValue(name: HistoryName, v: string): Problem | null {
  const t = v.trim();
  if (name !== EMB_URL || !t) return null;
  if (!URL.canParse(t)) return { code: 'url-bad' };
  return /^https?:$/.test(new URL(t).protocol) ? null : { code: 'url-scheme' };
}

/** 草稿里第一项自己先查不过的（照界面上的次序）；都过了是 null */
export function firstHistoryProblem(
  drafts: HistoryDrafts,
  items: Items,
): { name: HistoryName; problem: Problem } | null {
  for (const name of historyDrafted(drafts, items)) {
    const v = drafts[name];
    if (typeof v !== 'string') continue;
    const problem = checkHistoryValue(name, v);
    if (problem) return { name, problem };
  }
  return null;
}

/** 测试连接前自己先查的：地址、模型合起来（草稿盖在存着的上）缺一项就是必填；地址的写法不对 */
export function historyTestProblem(
  drafts: HistoryDrafts,
  items: Items,
): { name: HistoryName; problem: Problem } | null {
  const bad = firstHistoryProblem(drafts, items);
  if (bad) return bad;
  const merged = (name: typeof EMB_URL | typeof EMB_MODEL): string => {
    const v = drafts[name];
    return (typeof v === 'string' ? v : storedText(items[name])).trim();
  };
  if (!merged(EMB_URL)) return { name: EMB_URL, problem: { code: 'required' } };
  if (!merged(EMB_MODEL)) return { name: EMB_MODEL, problem: { code: 'model-empty' } };
  return null;
}

/**
 * 核心服务回 400 时，这一项的原因：认得的代号换成面板的说法，不认得的写「未接受」加服务给的原话；
 * 原因里没有这一项的是 undefined（不挂在哪一行下面）
 */
export function historyRejection(
  name: HistoryName,
  problems: readonly SettingProblemItem[] | undefined,
): Problem | undefined {
  const hit = problems?.find((p) => p.name === name);
  if (!hit) return undefined;
  switch (hit.code) {
    case 'required':
      return name === EMB_MODEL ? { code: 'model-empty' } : { code: 'required' };
    case 'url':
      return { code: 'url-bad' };
    case 'url-scheme':
      return { code: 'url-scheme' };
    default:
      return { code: 'rejected', detail: hit.text };
  }
}

/* ---------- 两个前缀 ---------- */

/** 前缀此刻（输入框里的字）是哪一种：默认的、空的（不加前缀）、自己写的 */
export function prefixKind(
  text: string,
  item: SettingItem | undefined,
): 'default' | 'none' | 'custom' {
  const t = text.trim();
  if (t === defaultPrefix(item)) return 'default';
  return t === '' ? 'none' : 'custom';
}

/* ---------- 测试连接的结果 ---------- */

/** 数字用千分位 */
export const grouped = (n: number): string => Math.round(n).toLocaleString('en-US');

export type HistoryProbe =
  | { phase: 'idle' }
  | { phase: 'busy' }
  | { phase: 'ok'; dimensions: number; durationMs: number }
  | { phase: 'fail'; error: string };

/** 测试连接的结果那一句：「连接正常，768 维，耗时 32 毫秒」「连接失败：无法连接到接口地址」；还没结果、请求中没有字（界面另写） */
export function historyProbeText(p: HistoryProbe): string | undefined {
  if (p.phase === 'ok')
    return `连接正常，${grouped(p.dimensions)} 维，耗时 ${grouped(p.durationMs)} 毫秒`;
  if (p.phase === 'fail') return `连接失败：${p.error}`;
  return undefined;
}

/* ---------- 状态一行 ---------- */

export interface StatusLine {
  text: string;
  /** 前面的小标记：ok 已就绪；busy 正在算（转圈）；warn 不可用；none 没有（语义检索未启用） */
  tone: 'ok' | 'busy' | 'warn' | 'none';
}

/** 索引的状态一行：五种之一。unavailable：这一组这次运行用不了（读设置时带的），不必等状态接口 */
export function historyStatusLine(
  status: HistoryStatusResponse | null,
  unavailable: boolean,
): StatusLine | undefined {
  if (unavailable || (status && !status.available)) {
    return { text: '检索历史消息不可用：索引库无法打开', tone: 'warn' };
  }
  if (!status || !status.available) return undefined;
  const head = `已索引 ${grouped(status.messages)} 条消息`;
  const v = status.vectors;
  switch (v.state) {
    case 'ready':
      return { text: `${head}，${grouped(v.total)} 个片段`, tone: 'ok' };
    case 'disabled':
      return { text: `${head}，语义检索未启用`, tone: 'none' };
    case 'computing':
      return {
        text: `${head}，正在计算片段 ${grouped(v.done)} / ${grouped(v.total)}`,
        tone: 'busy',
      };
    case 'failed':
      return { text: `${head}，语义检索不可用：${v.error}`, tone: 'warn' };
  }
}
