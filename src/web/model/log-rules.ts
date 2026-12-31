import { fullDay } from '@luoli/ui/controls';
import type { LogLine, LogsQuery } from '../../server/types';

/* 日志页的纯逻辑：解析一行、写成行上的关键字段、连着的相同警告和错误合并、筛选换成查询条件。不碰界面；取数在 logs.ts */

/** 解析过的一行。不是 JSON 的：fields 是 null，只有原文 */
export interface LogEntry {
  at: number;
  line: string;
  fields: Readonly<Record<string, unknown>> | null;
  /** 毫秒；没有时间的行是 undefined */
  time?: number;
  /** pino 的级别：30 普通、40 警告、50 错误 */
  level: number;
  /** 事件名（msg） */
  event: string;
  conversationId?: string;
  replyId?: string;
  /** 错误原因：状态码跟在前面 */
  reason?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

/** 错误原因的字，和它用掉了哪些字段（详情的「字段」里不再重复） */
function reasonOf(o: Record<string, unknown>, level: number) {
  const err = o.error;
  let text: string | undefined;
  const used: string[] = [];
  // 外部服务回了 2xx 以外的状态码时只记状态码（跳转同样算失败）。旧日志里这样的行是普通级别，不能看级别认
  const answered = num(o.status);
  if (o.msg === 'service.call' && err === undefined && answered !== undefined) {
    if (answered < 200 || answered > 299) {
      return { reason: `HTTP ${answered}`, used: [], status: answered };
    }
  }
  // 监听的执行失败时记在 outcome 上，同样不看级别
  const outcome = str(o.outcome);
  if (o.msg === 'monitor.check' && outcome !== undefined && outcome !== 'ok') {
    return answered === undefined
      ? { reason: outcome, used: ['outcome'], status: undefined }
      : { reason: `HTTP ${answered}`, used: [], status: answered };
  }
  if (typeof err === 'string') {
    text = str(err);
    used.push('error');
  } else if (isObject(err)) {
    text = str(err.message) ?? JSON.stringify(err);
    used.push(str(err.message) ? 'error.message' : 'error');
  } else if (str(o.errorType)) {
    text = str(o.errorType);
    used.push('errorType');
  } else if (level >= 40 && str(o.reason)) {
    text = str(o.reason);
    used.push('reason');
  }
  const status =
    (isObject(err) ? num(err.statusCode) : undefined) ??
    num(o.statusCode) ??
    (text !== undefined ? num(o.status) : undefined);
  if (text !== undefined) {
    return { reason: status === undefined ? text : `${status} ${text}`, used, status };
  }
  // 只有状态码的警告、错误：状态码就是原因
  if (level >= 40 && status !== undefined) return { reason: `HTTP ${status}`, used, status };
  // worker 没给出结论时只记着 empty，排在字段最后会被截掉
  if (level >= 40 && o.empty === true) return { reason: 'empty', used: ['empty'], status };
  return { reason: undefined, used, status: undefined };
}

export function parseLine({ at, line }: LogLine): LogEntry {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    o = undefined;
  }
  if (!isObject(o)) return { at, line, fields: null, level: 30, event: '' };
  const level = num(o.level) ?? 30;
  const time = Date.parse(str(o.time) ?? '');
  const { reason } = reasonOf(o, level);
  // worker 的行记的 replyId 是它自己的；「仅看此次回复」要用派它的那次回复
  const replyId = str(o.parentReplyId) ?? str(o.replyId);
  return {
    at,
    line,
    fields: o,
    level,
    event: str(o.msg) ?? '',
    ...(Number.isNaN(time) ? {} : { time }),
    ...(str(o.conversationId) ? { conversationId: str(o.conversationId) } : {}),
    ...(replyId ? { replyId } : {}),
    ...(reason ? { reason } : {}),
  };
}

/* ---------- 好读的写法 ---------- */

export function durationText(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const count = (n: number) => n.toLocaleString('en-US');

/** 写法同「此刻」：缓存是输入里的一部分，有的服务报得比输入多，最多算到输入 */
function usageTexts(u: unknown): string[] {
  if (!isObject(u)) return [];
  const input = num(u.input);
  const cache = num(u.cacheRead);
  const output = num(u.output);
  const out: string[] = [];
  if (input !== undefined) {
    const cached = cache === undefined ? '' : `（缓存 ${count(Math.min(cache, input))}）`;
    out.push(`输入 ${count(input)}${cached}`);
  }
  if (output !== undefined) out.push(`输出 ${count(output)}`);
  return out;
}

/** 行上不写的：级别、时间这些另有地方，id 和模型名详情里有 */
const HIDDEN = new Set(['level', 'time', 'pid', 'host', 'msg', 'modelId', 'ip', 'id', 'ok']);
const isId = (key: string) => /Id$/.test(key);
/** 不在表里的字段最多写几个 */
const MAX_OTHER = 3;
const MAX_VALUE = 60;

const clip = (s: string) => (s.length > MAX_VALUE ? s.slice(0, MAX_VALUE) + '…' : s);

/** 行上错误原因后面的几项关键字段 */
export function summaryOf(e: LogEntry): string[] {
  const o = e.fields;
  if (!o) return [];
  const { used, status } = reasonOf(o, e.level);
  const done = new Set(used.map((k) => k.split('.')[0]));
  if (status !== undefined) {
    done.add('statusCode');
    done.add('status');
  }
  const out: string[] = [];
  const other: string[] = [];
  const take = (key: string) => {
    done.add(key);
    return o[key];
  };
  // 没成功的结果排最前面，不占下面「表外字段」的名额，不然会被截掉。监听的执行已经写成错误原因
  if (o.msg === 'monitor.check') done.add('outcome');
  const outcome = str(o.outcome);
  if (!done.has('outcome') && outcome && outcome !== 'completed' && outcome !== 'ok') {
    out.push(`outcome ${clip(String(take('outcome')))}`);
  }
  const detail = str(o.detail);
  if (detail) out.push(clip(String(take('detail'))));
  const tool = str(o.tool);
  if (tool) out.push(String(take('tool')));
  const method = str(o.method);
  const path = str(o.path);
  if (method && path) {
    take('method');
    take('path');
    const code = done.has('status') ? undefined : num(o.status);
    if (code !== undefined) take('status');
    out.push(`${method} ${path}${code === undefined ? '' : ` ${code}`}`);
  }
  for (const [key, value] of Object.entries(o)) {
    if (done.has(key) || HIDDEN.has(key) || isId(key) || value === undefined || value === null) {
      continue;
    }
    const n = num(value);
    if ((key === 'durationMs' || key === 'ms') && n !== undefined) out.push(durationText(n));
    else if ((key === 'bytes' || key === 'bodyLength' || key === 'size') && n !== undefined)
      out.push(sizeText(n));
    else if (key === 'statusCode' && n !== undefined) out.push(`HTTP ${n}`);
    else if (key === 'attempt' && n !== undefined) out.push(`第 ${n} 次请求`);
    else if (key === 'step' && n !== undefined) out.push(`第 ${n} 步`);
    else if (key === 'willRetry') out.push(value ? '将重试' : '不再重试');
    else if (key === 'timeout' && value === true) out.push('超时');
    else if (key === 'networkError' && value === true) out.push('网络错误');
    else if (key === 'usage' && usageTexts(value).length) out.push(...usageTexts(value));
    else if ((key === 'requestRetries' || key === 'streamRetries') && n !== undefined) {
      const total = (num(o.requestRetries) ?? 0) + (num(o.streamRetries) ?? 0);
      done.add('requestRetries');
      done.add('streamRetries');
      if (total) out.push(`重试 ${total} 次`);
    } else if (key === 'outcome' && (value === 'completed' || value === 'ok')) continue;
    else if (other.length < MAX_OTHER) {
      other.push(
        `${key} ${clip(typeof value === 'object' ? JSON.stringify(value) : String(value))}`,
      );
    }
  }
  return [...out, ...other];
}

/** 详情「字段」一节：原样的字段名和值，嵌套的对象展开成 usage.input；上面已经写了的（级别、时间、事件名、错误原因）不重复 */
export function fieldsOf(e: LogEntry): [string, string][] {
  const o = e.fields;
  if (!o) return [];
  const used = new Set(['level', 'time', 'msg', ...(e.reason ? reasonOf(o, e.level).used : [])]);
  const out: [string, string][] = [];
  const walk = (key: string, v: unknown) => {
    if (used.has(key)) return;
    if (isObject(v) && Object.keys(v).length) {
      for (const [k, x] of Object.entries(v)) walk(`${key}.${k}`, x);
    } else {
      out.push([key, typeof v === 'string' ? v : JSON.stringify(v)]);
    }
  };
  for (const [k, v] of Object.entries(o)) walk(k, v);
  return out;
}

export const levelName = (level: number) => (level >= 50 ? '错误' : level >= 40 ? '警告' : '信息');

/* ---------- 时间 ---------- */

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function clockText(time: number): string {
  const t = new Date(time);
  return `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
}

export function fullTimeText(time: number): string {
  const t = new Date(time);
  return `${fullDay(t)} ${clockText(time)}.${pad(t.getMilliseconds(), 3)}`;
}

const weekday = (d: Date) => `周${'日一二三四五六'[d.getDay()]}`;
/** 今年的不写年份 */
const dateText = (d: Date, now: number) =>
  d.getFullYear() === new Date(now).getFullYear() ? fullDay(d).slice(5) : fullDay(d);

/** 列表里一天的标题：「12-28 周一」 */
export function dayTitle(time: number, now = Date.now()): string {
  const d = new Date(time);
  return `${dateText(d, now)} ${weekday(d)}`;
}

/**
 * 日期下拉里「最新」下面的各天：从今天往前到第一条日志那天，写作「12-29 今天」「12-28 昨天」「12-27 周日」。
 * value 是本地日期 YYYY-MM-DD
 */
export function dayOptions(first: string | undefined, now: number) {
  const from = Date.parse(first ?? '');
  if (Number.isNaN(from)) return [];
  const floor = new Date(from).setHours(0, 0, 0, 0);
  const out: { value: string; label: string }[] = [];
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  while (d.getTime() >= floor) {
    const name = ['今天', '昨天'][out.length] ?? weekday(d);
    out.push({ value: fullDay(d), label: `${dateText(d, now)} ${name}` });
    d.setDate(d.getDate() - 1);
  }
  return out;
}

/** 选了某一天：只要第二天零点（浏览器的时区）之前的 */
export function untilOfDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y!, m! - 1, d! + 1).toISOString();
}

/* ---------- 筛选 ---------- */

export interface LogFilters {
  level: 'all' | 'warn' | 'error';
  /** 空字符串是全部会话 */
  conversationId: string;
  /** 空字符串是「最新」，否则 YYYY-MM-DD */
  date: string;
  q: string;
  routine: boolean;
}

export const NO_FILTERS: LogFilters = {
  level: 'all',
  conversationId: '',
  date: '',
  q: '',
  routine: false,
};

export const isFiltered = (f: LogFilters, replyId: string | null) =>
  replyId !== null || f.level !== 'all' || !!f.conversationId || !!f.date || !!f.q.trim();

/** replyId 有值时是只看这次回复：常规事件一律带上 */
export function queryOf(f: LogFilters, replyId: string | null): LogsQuery {
  const q = f.q.trim();
  return {
    ...(f.level === 'all' ? {} : { level: f.level }),
    ...(f.conversationId ? { conversationId: f.conversationId } : {}),
    ...(f.date ? { until: untilOfDay(f.date) } : {}),
    ...(q ? { q } : {}),
    ...(replyId !== null ? { replyId, routine: true } : f.routine ? { routine: true } : {}),
  };
}

/* ---------- 列表的各条 ---------- */

export type LogRow =
  | { kind: 'end'; key: string }
  | { kind: 'day'; key: string; time: number }
  | { kind: 'line'; key: string; entry: LogEntry; member: boolean }
  | {
      kind: 'group';
      key: string;
      /** 这一组里的一条的位置：翻页、来新的以后还认得是同一组 */
      anchor: number;
      entries: LogEntry[];
      open: boolean;
    };

/** 能并成一行的键；不是警告、错误的不并 */
function mergeKey(e: LogEntry): string | null {
  if (e.level < 40 || !e.fields) return null;
  const day = e.time === undefined ? '' : fullDay(e.time);
  const f = e.fields;
  // 这两种没有会话 id，不带上是谁的话，不同服务的同一个错会并到一起
  const target =
    e.event === 'service.call' || e.event === 'monitor.check'
      ? [f.service, f.endpoint, f.source]
      : [];
  return JSON.stringify([day, e.event, e.reason, f.detail, e.conversationId, ...target]);
}

/**
 * 解析过的各行排成列表：连着的、事件名和错误原因和会话都一样的警告或错误并成一组，换日放分隔。
 * complete 是更早的已经取完：这时最上面才放日期和「已到最早的日志」。anchors 是上一次各组的 anchor，
 * 组里有它时沿用；expanded 是展开着的行的位置
 */
export function buildRows(
  entries: readonly LogEntry[],
  {
    complete,
    replyOnly = false,
    anchors,
    expanded,
  }: {
    complete: boolean;
    /** 只看这次回复：不写「已到最早的日志」 */
    replyOnly?: boolean;
    anchors: ReadonlySet<number>;
    expanded: ReadonlySet<number>;
  },
): { rows: LogRow[]; anchors: Set<number> } {
  const rows: LogRow[] = [];
  const next = new Set<number>();
  if (complete && !replyOnly && entries.length) rows.push({ kind: 'end', key: 'end' });
  let day: string | undefined;
  for (let i = 0; i < entries.length;) {
    const first = entries[i]!;
    if (first.time !== undefined) {
      const d = fullDay(first.time);
      if (d !== day && (day !== undefined || complete)) {
        rows.push({ kind: 'day', key: `d:${d}`, time: first.time });
      }
      day = d;
    }
    const k = mergeKey(first);
    let j = i + 1;
    while (k !== null && j < entries.length && mergeKey(entries[j]!) === k) j++;
    const group = entries.slice(i, j);
    i = j;
    if (k === null) {
      rows.push({ kind: 'line', key: `l:${first.at}`, entry: first, member: false });
      continue;
    }
    const anchor = group.find((e) => anchors.has(e.at))?.at ?? first.at;
    next.add(anchor);
    // 能并的单独一条时就用组的键：取回更早的把它并进一组以后，长列表还找得到它、位置不丢
    if (group.length === 1) {
      rows.push({ kind: 'line', key: `g:${anchor}`, entry: first, member: false });
      continue;
    }
    const open = group.some((e) => expanded.has(e.at));
    rows.push({ kind: 'group', key: `g:${anchor}`, anchor, entries: group, open });
    if (open) {
      for (const e of group) rows.push({ kind: 'line', key: `l:${e.at}`, entry: e, member: true });
    }
  }
  return { rows, anchors: next };
}
