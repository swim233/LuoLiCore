import type { SettingItem, SettingProblemItem, SettingValue } from '../../server/types';

/* 凭据的纯逻辑（ADR-0023）：一个服务的各项凭据哪几项算草稿、应用和测试各送什么、核心服务回 400 时原因落在哪一项、
   测试结果和出错的字。不碰界面和网络；状态与操作在 service-creds.ts（服务的凭据，草稿，应用时一起送）、tool-creds.ts（工具的凭据，存和清除马上送出），
   界面在 widgets/settings/ToolDetail.tsx。字照 .handoff/tool-settings/step-8/spec.md 的初稿。 */

/**
 * 一项凭据的草稿：不是密钥的是输入框里的字；密钥的字符串是粘贴的新值（空字符串是输入的地方开着、还没粘贴），null 是「应用后清除」。
 * 键在，不一定算草稿（见 isCredDraft）
 */
export type CredDraft = string | null;
export type CredDrafts = Record<string, CredDraft>;

/**
 * 由文件给出：自己没有值、指向文件的那个环境变量设了，而且设置文件里没有把这一项写成空字符串
 * （写成空字符串、来历是设置文件时算未设置，也不读文件）
 */
function fromFile(item: SettingItem): boolean {
  return item.kind === 'secret' && !item.set && !!item.file?.set && item.source !== 'file';
}

/** 密钥有没有设置：自己有值，或者自己没有值、由文件给出 */
export function credIsSet(item: SettingItem): boolean {
  if (item.kind === 'secret') return item.set || fromFile(item);
  return typeof item.value === 'string' && item.value.trim() !== '';
}

/** 「已设置」旁的小字：由文件给出时「由 {变量名} 指向的文件提供」 */
export function fileNote(item: SettingItem): string | undefined {
  return fromFile(item) && item.file ? `由 ${item.file.env} 指向的文件提供` : undefined;
}

/** 存着的文字（不是密钥的凭据） */
const storedText = (item: SettingItem): string =>
  item.kind !== 'secret' && typeof item.value === 'string' ? item.value : '';

/**
 * 这一项算不算草稿：不是密钥的，整理（去掉首尾空白）以后和存着的不一样（清空也算，应用后是未设置）；
 * 密钥的，粘贴了不是空的新值，或要清除（已设置的才算）
 */
export function isCredDraft(item: SettingItem, draft: CredDraft | undefined): boolean {
  if (draft === undefined) return false;
  if (item.kind === 'secret') return draft === null ? credIsSet(item) : draft.trim() !== '';
  return typeof draft === 'string' && draft.trim() !== storedText(item);
}

/** 算草稿的那几项（照 items 的次序） */
export function credDrafted(items: readonly SettingItem[], drafts: CredDrafts): string[] {
  return items.filter((i) => isCredDraft(i, drafts[i.name])).map((i) => i.name);
}

/** 应用时送什么（设置的名字 → 值）：文字整理后送，密钥清除送空字符串；也是测试时送的（只送有草稿的项） */
export function credValues(
  items: readonly SettingItem[],
  drafts: CredDrafts,
): Record<string, SettingValue> {
  const values: Record<string, SettingValue> = {};
  for (const name of credDrafted(items, drafts)) {
    const v = drafts[name];
    values[name] = v === null || v === undefined ? '' : v.trim();
  }
  return values;
}

/**
 * 草稿和存着的值一样（整理以后）的键可以去掉，免得盖住以后别处改了的存着的值。focused：正在输入的那项不去。
 * 密钥的键在就是输入的地方开着或要清除，由「取消」「撤销」去掉，这里不动它
 */
export function pruneCredDrafts(
  items: readonly SettingItem[],
  drafts: CredDrafts,
  focused: string | null,
): CredDrafts {
  const next: CredDrafts = {};
  let changed = false;
  for (const [name, v] of Object.entries(drafts)) {
    const item = items.find((i) => i.name === name);
    const keep = !item || item.kind === 'secret' || name === focused || isCredDraft(item, v);
    if (keep) next[name] = v;
    else changed = true;
  }
  return changed ? next : drafts;
}

/* ---------- 出错的原因 ---------- */

/** 一项凭据没存进去、没测通的原因：必填没填、服务给的那句话（config 等）、核心服务没收 */
export type CredProblem =
  { code: 'required' } | { code: 'config'; text: string } | { code: 'rejected'; text?: string };

/** 核心服务回 400 时各项的原因：只看属于这个目标的凭据（names），认得的代号换成面板的字，config 写服务给的那句话 */
export function credRejections(
  names: readonly string[],
  problems: readonly SettingProblemItem[] | undefined,
): Record<string, CredProblem> {
  const out: Record<string, CredProblem> = {};
  for (const name of names) {
    const hit = problems?.find((p) => p.name === name);
    if (!hit) continue;
    out[name] =
      hit.code === 'required'
        ? { code: 'required' }
        : hit.code === 'config'
          ? { code: 'config', text: hit.text }
          : { code: 'rejected', text: hit.text };
  }
  return out;
}

/** 红字：label 是这一项的名称 */
export function credProblemText(p: CredProblem, label: string): string {
  switch (p.code) {
    case 'required':
      return `请填写${label}`;
    case 'config':
      return p.text;
    case 'rejected':
      return p.text ? `核心服务未接受此值（${p.text}）` : '核心服务未接受此值';
  }
}

/** 认不出是哪一项的失败，写在操作条上：核心服务没响应；核心服务没收但原因里没有这几项（用它说的第一句） */
export type CredFoot = { kind: 'failed' } | { kind: 'rejected'; text: string };

export function footText(f: CredFoot): string {
  return f.kind === 'failed' ? '未保存：核心服务未响应' : `未保存：${f.text}`;
}

/* ---------- 测试 ---------- */

export type ProbeState =
  | { phase: 'idle' }
  | { phase: 'busy' }
  | { phase: 'ok'; seconds: string }
  | { phase: 'fail'; error: string }
  /** 核心服务没收（400）：n 项有误，原因写在对应的项下面 */
  | { phase: 'invalid'; n: number };

/** 测试的用时：毫秒换成秒，保留一位小数 */
export const probeSeconds = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(1);

/** 结果的字：请求中、通、不通、没收；没测过是 null（请求中的转圈由界面画） */
export function probeNote(p: ProbeState): string | null {
  switch (p.phase) {
    case 'ok':
      return `连接成功 · ${p.seconds} 秒`;
    case 'fail':
      return `连接失败：${p.error}`;
    case 'invalid':
      return `未测试：${p.n} 项有误`;
    case 'busy':
      return '正在请求…';
    default:
      return null;
  }
}

/** 测试的结果带不带红色：不通、没收 */
export const probeBad = (p: ProbeState): boolean => p.phase === 'fail' || p.phase === 'invalid';

/** 「测试将计入今日搜索」：这个工具声明了每天的上限时，测试旁边的一句小字 */
export const quotaNote = (quotaTitle: string): string => `测试将计入${quotaTitle}`;
