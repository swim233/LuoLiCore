import type { SettingItem, SettingProblemItem, SettingValue } from '../../server/types';
import type { Problem } from './settings-rules';

/* 模型的接口四项（地址、API key、附加请求头、模型）的纯逻辑：哪几项算草稿、送之前自己先查哪几条、核心服务回 400 时换成什么字、
   应用和测试连接各送什么。不碰界面和网络；状态与操作在 endpoint.ts。界面上的字照 .grill/settings/copy-final.json。 */

export const BASE_URL = 'LUOLI_BASE_URL';
export const API_KEY = 'LUOLI_API_KEY';
/** 附加请求头：多行的密钥，和 API key 一样只显示有没有设置 */
export const HEADERS = 'LUOLI_MODEL_HEADERS';
export const MODEL = 'LUOLI_MODEL';
/** 四项，照界面上的次序 */
const ENDPOINT = [BASE_URL, API_KEY, HEADERS, MODEL] as const;
export type EndpointName = (typeof ENDPOINT)[number];
/** 两项密钥 */
export type EndpointSecret = typeof API_KEY | typeof HEADERS;
export const isEndpointSecret = (name: EndpointName): name is EndpointSecret =>
  name === API_KEY || name === HEADERS;

/**
 * 四项里改过、还没应用的：地址和模型是输入框里此刻的字；两项密钥是粘贴的新值，null 是「应用后清除」。
 * 密钥的键在，就是替换的输入框开着（值可能还是空的）或要清除。
 * 键在，不一定算草稿：和存着的一样（改回去了）、密钥的输入框是空的，都不算（见 endpointDrafted）
 */
export type EndpointDrafts = {
  [BASE_URL]?: string;
  [MODEL]?: string;
  [API_KEY]?: string | null;
  [HEADERS]?: string | null;
};

/** 存着的文字项的值（核心服务读出来的，没有就是空） */
function storedText(item: SettingItem | undefined): string {
  return item && item.kind !== 'secret' && typeof item.value === 'string' ? item.value : '';
}

/** 密钥有没有设置 */
export const keyIsSet = (item: SettingItem | undefined): boolean =>
  item?.kind === 'secret' && item.set;

/** 这一项算不算草稿：文字项是整理（去掉首尾空白）以后和存着的不一样；密钥是要清除，或者粘贴了不是空的新值 */
export function isEndpointDraft(
  name: EndpointName,
  drafts: EndpointDrafts,
  items: Readonly<Record<string, SettingItem>>,
): boolean {
  if (!(name in drafts)) return false;
  const v = drafts[name];
  if (isEndpointSecret(name)) return v === null || (typeof v === 'string' && v.trim() !== '');
  return typeof v === 'string' && v.trim() !== storedText(items[name]);
}

/** 算草稿的那几项，照界面上的次序。核心服务没有这一项（版本旧）的不算 */
export function endpointDrafted(
  drafts: EndpointDrafts,
  items: Readonly<Record<string, SettingItem>>,
): EndpointName[] {
  return ENDPOINT.filter((name) => name in items && isEndpointDraft(name, drafts, items));
}

/**
 * 整理过的草稿值：文字去掉首尾空白，密钥清除送空字符串（和 PATCH 的写法一致：空字符串是清空）。附加请求头照原样送
 * （核心服务自己去首尾空白；报的行号照输入框里的实际行，面板先去掉开头的空行就对不上了）
 */
export function endpointValues(
  drafts: EndpointDrafts,
  items: Readonly<Record<string, SettingItem>>,
): Record<string, SettingValue> {
  const values: Record<string, SettingValue> = {};
  for (const name of endpointDrafted(drafts, items)) {
    const v = drafts[name];
    values[name] = v === null || v === undefined ? '' : name === HEADERS ? v : v.trim();
  }
  return values;
}

/** 草稿和存着的值一样（整理以后）的键可以去掉，免得盖住以后别处改了的存着的值。focused：正在输入的那项不去，用户打的字不被换掉 */
export function pruneEndpointDrafts(
  drafts: EndpointDrafts,
  items: Readonly<Record<string, SettingItem>>,
  focused: string | null,
): EndpointDrafts {
  const next: EndpointDrafts = {};
  let changed = false;
  for (const name of ENDPOINT) {
    if (!(name in drafts)) continue;
    // 密钥的键在就是输入框开着（值是字符串，可能还是空的）或要清除（null），由「取消」「撤销」去掉，这里不动它
    const keep = name === focused || isEndpointSecret(name) || isEndpointDraft(name, drafts, items);
    if (keep) (next as Record<string, unknown>)[name] = drafts[name];
    else changed = true;
  }
  return changed ? next : drafts;
}

/** 送之前自己先查的：地址须填、是合法的 URL、是 http 或 https；模型须填。v 是输入框里的字（这里整理） */
export function checkEndpointValue(name: EndpointName, v: string): Problem | null {
  const t = v.trim();
  if (name === BASE_URL) {
    if (!t) return { code: 'required' };
    if (!URL.canParse(t)) return { code: 'url-bad' };
    return /^https?:$/.test(new URL(t).protocol) ? null : { code: 'url-scheme' };
  }
  if (name === MODEL) return t ? null : { code: 'model-empty' };
  return null;
}

/** 草稿里第一项自己先查不过的（照界面上的次序）和它的原因；都过了是 null */
export function firstEndpointProblem(
  drafts: EndpointDrafts,
  items: Readonly<Record<string, SettingItem>>,
): { name: EndpointName; problem: Problem } | null {
  for (const name of endpointDrafted(drafts, items)) {
    const v = drafts[name];
    if (typeof v !== 'string') continue;
    const problem = checkEndpointValue(name, v);
    if (problem) return { name, problem };
  }
  return null;
}

/**
 * 核心服务回 400 时，这一项的原因：认得的代号换成面板的说法，不认得的写「未接受」加服务给的原话；
 * 原因里没有这一项的是 undefined（不挂在哪一行下面）
 */
export function endpointRejection(
  name: EndpointName,
  problems: readonly SettingProblemItem[] | undefined,
): Problem | undefined {
  const hit = problems?.find((p) => p.name === name);
  if (!hit) return undefined;
  switch (hit.code) {
    case 'required':
      return name === MODEL ? { code: 'model-empty' } : { code: 'required' };
    case 'url':
      return { code: 'url-bad' };
    case 'url-scheme':
      return { code: 'url-scheme' };
    default:
      return { code: 'rejected', detail: hit.text };
  }
}

/** 测试连接的用时：毫秒换成秒，保留一位小数 */
export const secondsText = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(1);
