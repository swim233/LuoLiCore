import { ApiError } from '../model/api';
import { link } from '../model/link';
import type { LogLine, LogsQuery, LogsResponse } from '../../server/types';

/* 模拟核心服务的日志：约 3000 条、跨 10 天，事件名和字段照真的；筛选、翻页照接口的约定真的做。
   全是编的 id 和 IP，不读真的日志。页面开着时每隔几秒长出一条（取的时候按过了多久补上） */

/** 造日志用的会话：编号、平台、洛璃回过的消息（id 就是回复 id） */
export interface LogSeed {
  id: string;
  web: boolean;
  replies: { id: string; at: number; failed: boolean }[];
}

interface Row {
  at: number;
  line: string;
  time: number;
  fields: Record<string, unknown> | null;
}

const DAY = 86_400_000;
const PAGE = 200;
/** 一次最多找过多少行：筛得很严时回的可能不满、甚至是空的 */
const SCAN = 1200;
const GROW_MS = 4000;

const bytes = new TextEncoder();
let rows: Row[] = [];
let size = 0;
let grownAt = 0;
let seeds: LogSeed[] = [];
let made = 0;
/** 造过（或造的时候太早、不要了）的回复；页面上新回的那些补进日志 */
const known = new Set<string>();

/* 固定的随机数：每次打开看到的是同一批 */
let seed = 7;
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const int = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const oneOf = <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!;
const hex = (n: number) => Array.from({ length: n }, () => int(0, 15).toString(16)).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;

type Level = 30 | 40 | 50;
type Draft =
  { time: number; level: Level; msg: string; fields: object } | { time: number; raw: string };

const ev = (time: number, msg: string, fields: object, level: Level = 30): Draft => ({
  time,
  level,
  msg,
  fields,
});

function push(d: Draft) {
  const line =
    'raw' in d
      ? d.raw
      : JSON.stringify({
          level: d.level,
          time: new Date(d.time).toISOString(),
          pid: 48213,
          host: 'api.example.com',
          ...d.fields,
          msg: d.msg,
        });
  rows.push({
    at: size,
    line,
    time: d.time,
    fields: 'raw' in d ? null : (JSON.parse(line) as Record<string, unknown>),
  });
  size += bytes.encode(line).length + 1;
}

/* cacheRead 是 input 的一部分 */
const usage = () => {
  const input = int(3000, 42000);
  const output = int(40, 900);
  return { input, output, total: input + output, cacheRead: int(0, input) };
};

/** 一次回复的全套：请求模型、（有时）调工具、结束或出错。kind：ok、retry、failed */
function reply(
  convId: string,
  replyId: string,
  end: number,
  kind: 'ok' | 'retry' | 'failed',
  tool: boolean,
): Draft[] {
  const base = { conversationId: convId, replyId, modelId: 'demo-chat' };
  const out: Draft[] = [];
  let t = end - int(9000, 26000);
  const start = t;
  let attempt = 1;
  if (kind !== 'ok') {
    out.push(
      ev(
        (t += 900),
        'model.attempt',
        {
          ...base,
          attempt,
          step: 1,
          durationMs: int(300, 1200),
          requestId: uuid(),
          phase: 'request',
          ok: false,
          statusCode: 429,
          willRetry: true,
        },
        40,
      ),
    );
    attempt++;
  }
  if (tool) {
    out.push(
      ev((t += int(1200, 2500)), 'model.attempt', {
        ...base,
        attempt: attempt++,
        step: 1,
        durationMs: int(900, 2600),
        requestId: uuid(),
        phase: 'stream',
        ok: true,
      }),
      ev(t + int(400, 3000), 'tool.end', {
        ...base,
        tool: oneOf(['fetch', 'web_search', 'call_service', 'memory_add']),
        toolCallId: 'call_' + hex(10),
        step: 1,
        durationMs: int(120, 3200),
        outcome: 'ok',
        resultLength: int(200, 18000),
      }),
    );
  }
  if (kind === 'failed') {
    out.push(
      ev(
        end - 200,
        'model.attempt',
        {
          ...base,
          attempt,
          step: tool ? 2 : 1,
          durationMs: int(400, 1500),
          requestId: uuid(),
          phase: 'request',
          ok: false,
          statusCode: 429,
          willRetry: false,
        },
        40,
      ),
      ev(
        end,
        'reply.failed',
        {
          ...base,
          sessionId: uuid(),
          durationMs: end - start,
          attempts: attempt,
          requestRetries: 2,
          streamRetries: 0,
          steps: tool ? 1 : 0,
          toolCalls: tool ? 1 : 0,
          saved: tool,
          error: {
            type: 'AI_APICallError',
            message: 'Rate limit reached for requests',
            statusCode: 429,
            responseBody: {
              message: 'Rate limit reached for requests',
              type: 'rate_limit_error',
              code: 'rate_limit_exceeded',
            },
            retries: 2,
          },
        },
        50,
      ),
    );
    return out;
  }
  out.push(
    ev(end - 60, 'model.attempt', {
      ...base,
      attempt,
      step: tool ? 2 : 1,
      durationMs: int(1500, 8000),
      requestId: uuid(),
      phase: 'stream',
      ok: true,
    }),
    ev(end, 'reply.end', {
      ...base,
      sessionId: uuid(),
      durationMs: end - start,
      attempts: attempt,
      requestRetries: kind === 'retry' ? 1 : 0,
      streamRetries: 0,
      steps: tool ? 2 : 1,
      toolCalls: tool ? 1 : 0,
      outcome: 'completed',
      finishReason: 'stop',
      usage: usage(),
    }),
  );
  return out;
}

/** 派了三个 worker 的一次回复：一个给了结论，一个请求失败，一个没给出结论 */
function dispatched(convId: string, end: number): Draft[] {
  const replyId = uuid();
  const base = { conversationId: convId, replyId, modelId: 'demo-chat' };
  const worker = () => ({
    conversationId: convId,
    replyId: hex(16),
    parentReplyId: replyId,
    modelId: 'demo-chat',
    purpose: 'worker',
  });
  const [done, broken, silent] = [worker(), worker(), worker()];
  const start = end - 40_000;
  const attempt = (at: number, fields: object, n: number, step: number) =>
    ev(at, 'model.attempt', {
      ...fields,
      attempt: n,
      step,
      durationMs: int(900, 2600),
      requestId: uuid(),
      phase: 'stream',
      ok: true,
    });
  const tool = (at: number, fields: object, name: string, durationMs = int(120, 3200)) =>
    ev(at, 'tool.end', {
      ...fields,
      tool: name,
      toolCallId: 'call_' + hex(10),
      step: 1,
      durationMs,
      outcome: 'ok',
      resultLength: int(200, 18000),
    });
  const stats = (attempts: number, steps: number, toolCalls: number, durationMs: number) => ({
    attempts,
    requestRetries: 0,
    streamRetries: 0,
    steps,
    toolCalls,
    durationMs,
  });
  return [
    attempt(start + 1500, base, 1, 1),
    ...[done, broken, silent].map((w) => ev(start + 1600, 'worker.start', { ...w, tools: 9 })),
    attempt(start + 4000, done, 1, 1),
    tool(start + 6000, done, 'web_search'),
    ev(
      start + 7000,
      'model.attempt',
      {
        ...broken,
        attempt: 1,
        step: 1,
        durationMs: 640,
        requestId: uuid(),
        phase: 'request',
        ok: false,
        statusCode: 401,
        willRetry: false,
      },
      40,
    ),
    ev(
      start + 7100,
      'worker.failed',
      {
        ...broken,
        ...stats(1, 0, 0, 5500),
        errorType: 'APICallError 401',
        error: { type: 'AI_APICallError', message: 'Invalid API key', statusCode: 401 },
      },
      40,
    ),
    attempt(start + 8000, silent, 1, 1),
    tool(start + 10_000, silent, 'fetch'),
    attempt(start + 13_000, silent, 2, 2),
    ev(
      start + 13_100,
      'worker.failed',
      { ...silent, ...stats(2, 2, 1, 11_500), usage: usage(), empty: true },
      40,
    ),
    tool(start + 15_000, done, 'fetch'),
    attempt(start + 19_000, done, 2, 2),
    ev(start + 19_100, 'worker.end', {
      ...done,
      ...stats(2, 2, 2, 17_500),
      usage: usage(),
      conclusionChars: 812,
    }),
    ...[17_500, 5500, 11_500].map((ms) => tool(start + 19_200, base, 'run_worker', ms)),
    attempt(end - 60, base, 2, 2),
    ev(end, 'reply.end', {
      ...base,
      sessionId: uuid(),
      durationMs: end - start,
      attempts: 2,
      requestRetries: 0,
      streamRetries: 0,
      steps: 2,
      toolCalls: 3,
      outcome: 'completed',
      finishReason: 'stop',
      usage: usage(),
    }),
  ];
}

/** 一条常规事件；fail 是失败的那种（telegram.ignored 没有失败） */
function routine(time: number, fail = false): Draft {
  const kind = fail
    ? oneOf(['service', 'web', 'monitor'] as const)
    : oneOf(['tg', 'web', 'service', 'monitor'] as const);
  if (kind === 'tg') {
    return ev(time, 'telegram.ignored', {
      chatType: 'supergroup',
      chatId: '-100' + int(1000000000, 1999999999),
    });
  }
  if (kind === 'web') {
    const path = oneOf([
      '/api/today',
      '/api/tasks',
      '/api/conversations',
      '/api/settings',
      '/api/avatars',
    ]);
    return ev(time, 'web.request', {
      method: 'GET',
      path,
      status: fail ? oneOf([401, 500]) : 200,
      ms: int(1, fail ? 900 : 40),
      ip: '203.0.113.' + int(2, 250),
    });
  }
  if (kind === 'service') {
    // 回了状态码的记状态码和正文长度（不分成败）；没收到回应的记 error
    const answered = !fail || rand() < 0.7;
    return ev(
      time,
      'service.call',
      {
        service: 'qweather',
        endpoint: oneOf(['now', 'warning', 'daily']),
        ...(answered
          ? fail
            ? { status: oneOf([429, 502]), bodyLength: int(40, 400) }
            : { status: 200, bodyLength: int(600, 90_000) }
          : { error: 'network' }),
        durationMs: int(90, 1400),
        requestsToday: int(1, 400),
      },
      fail ? 40 : 30,
    );
  }
  return ev(
    time,
    'monitor.check',
    {
      source: int(1, 6),
      service: 'qweather',
      endpoint: 'warning',
      ...(fail ? { outcome: 'status', status: 502 } : { outcome: 'ok' }),
      items: fail ? 0 : int(0, 6),
      new: fail ? 0 : int(0, 1),
      durationMs: int(100, 900),
    },
    fail ? 40 : 30,
  );
}

/** 一段连着的 Telegram 断线报错 */
function pollErrors(
  from: number,
  n: number,
  message = 'NetworkError: request to Telegram failed, reason: connect ETIMEDOUT 149.154.167.220:443',
): Draft[] {
  return Array.from({ length: n }, (_, i) =>
    ev(
      from + i * 31_000,
      'chat.warn',
      {
        sdk: 'telegram',
        detail: 'Telegram polling request failed',
        error: message,
        retryDelayMs: Math.min(1000 * 2 ** i, 30_000),
        consecutiveFailures: i + 1,
      },
      40,
    ),
  );
}

const LONG_ERROR = `Error: 插件 rss 返回的内容解析不了
响应：{"code":"invalid_feed","message":"第 1 行第 1 列不是 XML","detail":"<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head>"}
    at parseFeed (plugins/rss/index.ts:88:11)
    at async poll (plugins/rss/index.ts:142:18)
    at async Timeout._onTimeout (src/server/plugin-host/extensions.ts:301:9)`;

function build(now: number) {
  rows = [];
  size = 0;
  seed = 7;
  const drafts: Draft[] = [];
  const from = now - 10 * DAY;
  // 种子数据里洛璃的回复（出错的那几条对得上会话里的消息），每个会话只取最近的几十条
  for (const s of seeds) {
    for (const r of s.replies.filter((x) => x.at > from).slice(-60)) {
      drafts.push(...reply(s.id, r.id, r.at, r.failed ? 'failed' : 'ok', rand() < 0.3));
    }
  }
  const at = () => from + Math.floor(rand() * (now - from - 60_000));
  for (let i = 0; i < 260; i++) {
    const kind = i % 29 === 0 ? 'failed' : i % 11 === 0 ? 'retry' : 'ok';
    drafts.push(...reply(oneOf(seeds).id, uuid(), at(), kind, rand() < 0.35));
  }
  for (let i = 0; i < 1900; i++) drafts.push(routine(at()));
  for (let i = 0; i < 36; i++) drafts.push(routine(at(), true));
  // 最近一小时里常规事件多一些，打开「显示常规事件」就看得到
  for (let i = 0; i < 60; i++) drafts.push(routine(now - int(10_000, 3_600_000), i % 17 === 0));
  drafts.push(...pollErrors(now - 3 * 3_600_000, 37));
  drafts.push(...pollErrors(now - 2 * DAY, 4, 'Error: Telegram API error 502: Bad Gateway'));
  drafts.push(...pollErrors(now - 5 * DAY, 3));
  drafts.push(...pollErrors(now - 26 * 60_000, 2, 'Error: socket hang up'));
  const conv = seeds[0]!.id;
  drafts.push(...dispatched(conv, now - 9 * 60_000));
  drafts.push(
    ev(
      now - 52 * 60_000,
      'web.error',
      { method: 'GET', path: '/api/today', error: LONG_ERROR },
      50,
    ),
    ev(
      now - 47 * 60_000,
      'plugins.listener_failed',
      { error: 'TypeError: Cannot read properties of undefined' },
      50,
    ),
    ev(
      now - 41 * 60_000,
      'telegram.rich_unavailable',
      {
        conversationId: conv,
        error: { type: 'GrammyError', message: 'Bad Request: method not found' },
      },
      40,
    ),
    {
      time: now - 35 * 60_000,
      raw: '(node:48213) ExperimentalWarning: SQLite is an experimental feature and might change at any time',
    },
    ev(now - 21 * 60_000, 'telegram.edited', { conversationId: conv, messageId: 8812 }),
    ev(now - 18 * 60_000, 'memory.added', {
      conversationId: conv,
      by: 'assistant',
      count: 1,
      replyId: uuid(),
    }),
    ev(now - 12 * 60_000, 'task.created', { conversationId: conv, taskId: 14, kind: 'monitor' }),
  );
  drafts.sort((a, b) => a.time - b.time);
  for (const d of drafts) if (d.time <= now) push(d);
}

/** 新长出的一条：回复、常规事件掺着来 */
function grow(time: number) {
  made++;
  const conv = oneOf(seeds).id;
  if (made % 3 === 0) push(routine(time));
  else if (made % 7 === 0) {
    push(
      ev(
        time,
        'telegram.rich_unavailable',
        {
          conversationId: conv,
          error: { type: 'GrammyError', message: 'Bad Request: method not found' },
        },
        40,
      ),
    );
  } else {
    push(
      ev(time, 'reply.end', {
        conversationId: conv,
        replyId: uuid(),
        modelId: 'demo-chat',
        sessionId: uuid(),
        durationMs: int(2000, 30_000),
        attempts: 1,
        requestRetries: 0,
        streamRetries: 0,
        steps: 1,
        toolCalls: 0,
        outcome: 'completed',
        finishReason: 'stop',
        usage: usage(),
      }),
    );
  }
}

function ensure(source: () => LogSeed[]) {
  const now = Date.now();
  if (!rows.length) {
    seeds = source();
    if (!seeds.length) seeds = [{ id: 'none', web: false, replies: [] }];
    known.clear();
    for (const s of seeds) for (const r of s.replies) known.add(r.id);
    build(now);
    grownAt = now;
    return;
  }
  for (const s of source()) {
    for (const r of s.replies) {
      if (known.has(r.id)) continue;
      known.add(r.id);
      for (const d of reply(s.id, r.id, r.at, r.failed ? 'failed' : 'ok', false)) push(d);
    }
  }
  const n = Math.floor((now - grownAt) / GROW_MS);
  if (n <= 0) return;
  for (let i = Math.min(n, 50) - 1; i >= 0; i--) grow(now - i * GROW_MS);
  grownAt += n * GROW_MS;
}

/* 以下两个函数照 server/logs/filter.ts 写（面板不引核心服务的代码） */
function isRoutine({ level, msg, status, error, outcome }: Record<string, unknown>): boolean {
  if (Number(level) >= 40) return false;
  switch (msg) {
    case 'telegram.ignored':
      return true;
    case 'web.request':
      return Number(status) < 400;
    case 'service.call':
      return error === undefined && Number(status) >= 200 && Number(status) < 300;
    case 'monitor.check':
      return outcome === 'ok';
    default:
      return false;
  }
}

function matcher({ until, level, conversationId, replyId, q, routine }: LogsQuery) {
  const min = level && { warn: 40, error: 50 }[level];
  const untilMs = until === undefined ? undefined : Date.parse(until);
  const needles = q && [q, JSON.stringify(q).slice(1, -1)].map((text) => text.toLowerCase());
  return ({ line, fields }: Row) => {
    if (needles) {
      const text = line.toLowerCase();
      if (!needles.some((needle) => text.includes(needle))) return false;
    }
    if (min !== undefined && !(Number(fields?.level) >= min)) return false;
    if (conversationId !== undefined && fields?.conversationId !== conversationId) return false;
    if (replyId !== undefined && fields?.replyId !== replyId && fields?.parentReplyId !== replyId) {
      return false;
    }
    // 没有时间的行说不出在不在这个时刻之前，不给
    const time = typeof fields?.time === 'string' ? Date.parse(fields.time) : NaN;
    if (untilMs !== undefined && !(time < untilMs)) return false;
    return routine === true || !fields || !isRoutine(fields);
  };
}

export function queryLogs(q: LogsQuery, source: () => LogSeed[]): LogsResponse {
  if (link.get().phase === 'down') throw new ApiError('与核心服务的连接中断', 0);
  ensure(source);
  const ok = matcher(q);
  const first = new Date(rows[0]!.time).toISOString();
  const line = ({ at, line }: Row): LogLine => ({ at, line });
  if (q.after !== undefined) {
    if (q.after > size) return { lines: [], before: null, end: size, first, reset: true };
    const found: Row[] = [];
    let end = size;
    for (const r of rows) {
      if (r.at < q.after || !ok(r)) continue;
      if (found.length === PAGE) {
        end = r.at;
        break;
      }
      found.push(r);
    }
    return { lines: found.map(line), before: null, end, first };
  }
  let i = rows.length;
  while (i > 0 && q.before !== undefined && rows[i - 1]!.at >= q.before) i--;
  // 这一天之后的直接越过，不占一次最多找的行数
  const until = q.until === undefined ? Infinity : Date.parse(q.until);
  while (i > 0 && rows[i - 1]!.time >= until) i--;
  const found: Row[] = [];
  const stop = Math.max(0, i - SCAN);
  while (i > stop && found.length < PAGE) {
    const r = rows[--i]!;
    if (ok(r)) found.push(r);
  }
  return { lines: found.reverse().map(line), before: i > 0 ? rows[i]!.at : null, end: size, first };
}

/* ---------- 演示控制 ---------- */

/** 模拟数据整批换掉时：下一次取时重新造 */
export function resetMockLogs() {
  rows = [];
  size = 0;
}

export function addMockErrors() {
  if (!rows.length) return;
  for (const d of pollErrors(Date.now(), 8)) {
    push({ ...d, time: Date.now() } as Draft);
  }
}
