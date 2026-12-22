import type { SettingItem, SettingProblemItem, SettingValue } from '../../server/types';

/* 设置的纯逻辑：值怎么整理、送之前面板自己先查哪几条、核心服务不收时换成什么字、「撤销」时送什么、白名单的增删。
   不碰界面和网络；状态与存取在 settings.ts。 */

/** 有值的项（不含密钥） */
export type ValueItem = Exclude<SettingItem, { kind: 'secret' }>;
export const isValueItem = (item: SettingItem | undefined): item is ValueItem =>
  item !== undefined && item.kind !== 'secret';

/** 时区（ADR-0034）、登录通知（要通知的 Telegram 用户 id）、owner（Telegram 用户 id）这三项的名字：面板自己多查一条 */
export const TIMEZONE = 'LUOLI_TIMEZONE';
export const LOGIN_NOTIFY = 'LUOLI_LOGIN_NOTIFY';
export const OWNER = 'LUOLI_TELEGRAM_OWNER';
/** 登录通知的用户须在这一项（允许私聊的用户）里 */
export const PRIVATE_USERS = 'LUOLI_TELEGRAM_USERS';

/** 两项之间有先后约束的设置：等待合并不能大于最长等待 */
export const WAIT = 'LUOLI_TELEGRAM_WAIT_SECONDS';
export const MAX_WAIT = 'LUOLI_TELEGRAM_MAX_WAIT_SECONDS';

export function sameValue(a: SettingValue | undefined, b: SettingValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }
  return a === b;
}

const unique = (xs: string[]) => [...new Set(xs)];

/**
 * 送之前的整理，也是和存着的值比有没有改的写法：文字、地址去掉首尾空白；白名单每项去掉首尾空白、去掉空的；
 * 唤醒词再转小写、去重（和核心服务存的写法一致）。其余原样
 */
export function cleanValue(item: ValueItem, raw: SettingValue): SettingValue {
  const list = () => (Array.isArray(raw) ? raw : []).map((x) => x.trim());
  switch (item.kind) {
    case 'text':
    case 'url':
      return String(raw).trim();
    case 'ids':
      return list().filter(Boolean);
    case 'words':
      return unique(
        list()
          .map((x) => x.toLowerCase())
          .filter(Boolean),
      );
    default:
      return raw;
  }
}

/* ---------- 没存进去的原因 ---------- */

/** 重试的做法：commit 是把控件里的值重新走一遍（校验、保存）；undo 是再送一次撤销的那个值（null 是恢复） */
type Retry = 'commit' | { undo: SettingValue | null };

/** 一项没存进去的原因：代号加核心服务给的原话（认不得的代号才用）；换成字在 problemText */
export interface Problem {
  code:
    | 'required'
    | 'words'
    | 'nan'
    | 'dup'
    | 'wait-long'
    | 'wait-short'
    | 'url-scheme'
    | 'url-bad'
    | 'model-empty'
    | 'tz-bad'
    | 'not-allowed'
    | 'failed'
    | 'rejected';
  /** rejected 时核心服务给的原因 */
  detail?: string;
  retry?: Retry;
  /** 这次修改本来就不出行上的「已保存 · 撤销」（白名单的移除，撤销在底部的提示里）：重试成功也不出 */
  quiet?: boolean;
}

/** 红字的写法。label 是这一项的名称（「请填写{名称}」用） */
export function problemText(problem: Problem, label: string): string {
  switch (problem.code) {
    case 'required':
      return `请填写${label}`;
    case 'words':
      return '须至少保留一个唤醒词';
    case 'nan':
      return 'id 须为数字';
    case 'dup':
      return '此 id 已在列表中';
    case 'wait-long':
      return '不能长于「最长等待」';
    case 'wait-short':
      return '不能短于「等待合并」';
    case 'url-scheme':
      return '地址须以 http:// 或 https:// 开头';
    case 'url-bad':
      return '不是合法的 URL';
    case 'model-empty':
      return '请填写模型 id';
    case 'tz-bad':
      return '时区无效';
    case 'not-allowed':
      return '须为允许私聊的用户';
    case 'failed':
      return '未保存：核心服务未响应';
    case 'rejected':
      return problem.detail
        ? `未保存：核心服务未接受此值（${problem.detail}）`
        : '未保存：核心服务未接受此值';
  }
}

/**
 * 是不是有效的时区名：照核心服务的认法（ADR-0034）——`Intl.DateTimeFormat` 建得出来（不抛错，大小写、别名都认），并且它给出的规范写法
 * 不是 UTC 偏移量（`+08:00` 这样的 Intl 认、进程的 TZ 不认，会悄悄退回系统时区）。空的（未填写）不归这里管，由调用的人先判
 */
export function isTimeZone(name: string): boolean {
  try {
    const zone = new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone;
    return !/^[+-]/.test(zone);
  } catch {
    return false;
  }
}

/**
 * 送之前面板自己先查的几条（不过就不送）：必填的清空了、唤醒词一个不剩、id 不是数字或重复、等待合并和最长等待的先后。
 * v 是 cleanValue 整理过的；other 取别的项存着的值（先后约束用）
 */
export function checkValue(
  item: ValueItem,
  v: SettingValue,
  other: (name: string) => SettingValue | undefined,
): Problem | null {
  if (item.name === TIMEZONE)
    return v === '' || isTimeZone(v as string) ? null : { code: 'tz-bad' };
  if (item.name === LOGIN_NOTIFY || item.name === OWNER) {
    if (v === '') return null;
    if (!/^\d+$/.test(v as string)) return { code: 'nan' };
    // owner 不要求在允许私聊的用户里
    if (item.name === OWNER) return null;
    const users = other(PRIVATE_USERS);
    return Array.isArray(users) && users.includes(v as string) ? null : { code: 'not-allowed' };
  }
  switch (item.kind) {
    case 'text':
    case 'url':
      return item.required && v === '' ? { code: 'required' } : null;
    case 'words':
      return (v as string[]).length === 0 ? { code: 'words' } : null;
    case 'ids': {
      const ids = v as string[];
      if (ids.some((x) => !/^-?\d+$/.test(x))) return { code: 'nan' };
      return new Set(ids).size === ids.length ? null : { code: 'dup' };
    }
    case 'int': {
      const n = v as number;
      const peer = other(item.name === WAIT ? MAX_WAIT : item.name === MAX_WAIT ? WAIT : '');
      if (typeof peer !== 'number') return null;
      if (item.name === WAIT && n > peer) return { code: 'wait-long', retry: 'commit' };
      if (item.name === MAX_WAIT && n < peer) return { code: 'wait-short', retry: 'commit' };
      return null;
    }
    default:
      return null;
  }
}

/** 核心服务回 400 时，这一项的原因：认得的代号换成面板的说法，不认得的写「未接受」加服务给的原话 */
export function rejectedProblem(
  name: string,
  problems: readonly SettingProblemItem[] | undefined,
  message: string,
): Problem {
  const hit = problems?.find((p) => p.name === name);
  const retry: Retry = 'commit';
  // 时区：核心服务不收时（代号 timezone）写面板自己的那句，面板先查过的是同一条
  if (hit?.code === 'timezone') return { code: 'tz-bad', retry };
  // 登录通知：不在允许私聊的用户里，写面板自己查过的那句（同核心服务的原话）；别的（不是数字 id 等）照下面的写法
  if (hit?.code === 'not-private-user') return { code: 'not-allowed', retry };
  switch (hit?.code) {
    case 'required':
      return { code: 'required', retry };
    case 'words':
      return { code: 'words', retry };
    case 'ids':
      return { code: 'nan', retry };
    case 'wait-order':
      return { code: 'wait-long', retry };
    case 'max-wait-order':
      return { code: 'wait-short', retry };
    default:
      return { code: 'rejected', detail: hit?.text ?? message, retry };
  }
}

/** 撤销时送什么：存之前在设置文件里就送原来的值，不在（来历是环境变量或默认值）就送 null（恢复）。原来的样子由面板自己记，不靠响应 */
export function undoValue(before: SettingItem | undefined): SettingValue | null {
  if (!isValueItem(before) || before.source !== 'file' || before.value === undefined) return null;
  return Array.isArray(before.value) ? [...before.value] : before.value;
}

/**
 * 刚存好、还没出过提示条的项：flash 里每一项带一个递增的序号 n，和上次见到的不同就是新存好的一次（同一项连着存两次是两次）。
 * seen 随之更新：flash 里没有了的项从 seen 里去掉，下次这一项再存好才会又出一次
 */
export function freshSaves(
  flash: Record<string, { n: number }>,
  seen: Map<string, number>,
): string[] {
  for (const name of [...seen.keys()]) if (!(name in flash)) seen.delete(name);
  const out: string[] = [];
  for (const [name, f] of Object.entries(flash)) {
    if (seen.get(name) === f.n) continue;
    seen.set(name, f.n);
    out.push(name);
  }
  return out;
}

/** 恢复（送 null）以后这一项会是什么：服务给的 fallback，没有就用默认值。恢复没存进去时，控件里先显示它 */
export function restoredValue(item: SettingItem | undefined): SettingValue | undefined {
  if (!isValueItem(item)) return undefined;
  return item.fallback ? item.fallback.value : item.default;
}

/* ---------- 白名单 ---------- */

/** 加一个 id：整理、查是不是数字、是不是已经在了；空的不算（什么都不做） */
export function addId(
  list: readonly string[],
  raw: string,
): { ok: true; list: string[] } | { ok: false; code: 'empty' | 'nan' | 'dup' } {
  const id = raw.trim();
  if (!id) return { ok: false, code: 'empty' };
  if (!/^-?\d+$/.test(id)) return { ok: false, code: 'nan' };
  if (list.includes(id)) return { ok: false, code: 'dup' };
  return { ok: true, list: [...list, id] };
}

export const removeId = (list: readonly string[], id: string): string[] =>
  list.filter((x) => x !== id);

/** 加 id 时红字的写法 */
export const addIdText = (code: 'nan' | 'dup'): string => problemText({ code }, '');

/** 白名单里一行的名称：核心服务认得的写名称，不认得的（还没有它的会话）写这一句 */
export const idName = (names: Readonly<Record<string, string>> | undefined, id: string): string =>
  names?.[id] ?? '尚无会话';
