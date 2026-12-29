import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSecrets } from '../../core/index.js';
import { createApp } from '../app.js';
import { createEvents } from '../events.js';
import {
  emptyLive,
  emptyViews,
  recordingLogger,
  testAuth,
  testHost,
  testPort,
  testStatus,
} from '../test-kit.js';
import type { LogLine, LogsResponse } from '../types.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Params = Record<string, string | number | boolean>;

/** 装一套接口，日志是临时目录里的文件；content 不给时文件不存在 */
async function setup(
  content?: string,
  { redact = (text: string) => text }: { redact?: (text: string) => string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-logs-'));
  dirs.push(dir);
  const file = join(dir, 'luoli.log');
  if (content !== undefined) writeFileSync(file, content);
  const { logger, entries } = recordingLogger();
  const { auth, headers } = await testAuth(logger);
  const app = createApp({
    port: testPort,
    auth,
    dist: dir,
    events: createEvents({ hello: () => ({ ...testStatus, live: emptyLive }), logger }),
    views: emptyViews(),
    status: () => testStatus,
    logger,
    logs: { file, redact },
  });
  const request = (path: string, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { host: testHost, ...headers, ...init.headers } });
  const get = async (params: Params = {}) => {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) query.set(name, String(value));
    const response = await request(`/api/logs?${query}`);
    expect(response.status).toBe(200);
    return (await response.json()) as LogsResponse;
  };
  /** 从最新的翻到最早的，拼起来 */
  const older = async (params: Params = {}) => {
    const lines: LogLine[] = [];
    let page = await get(params);
    for (;;) {
      expect(page.lines.length).toBeLessThanOrEqual(200);
      lines.unshift(...page.lines);
      if (page.before === null) return lines;
      page = await get({ ...params, before: page.before });
    }
  };
  /** 从 after 起一直接到没有新的，拼起来 */
  const newer = async (after: number, params: Params = {}) => {
    const lines: LogLine[] = [];
    for (;;) {
      const page = await get({ ...params, after });
      expect(page.lines.length).toBeLessThanOrEqual(200);
      lines.push(...page.lines);
      if (page.end === after) return lines;
      after = page.end;
    }
  };
  return { file, app, request, get, older, newer, entries };
}

/** 文件里该给的各行：写全了的、不是空行的，连同位置 */
function linesOf(content: string): LogLine[] {
  const lines: LogLine[] = [];
  let at = 0;
  for (const line of content.split('\n').slice(0, -1)) {
    if (line) lines.push({ at, line });
    at += Buffer.byteLength(line) + 1;
  }
  return lines;
}

const start = Date.parse('2026-12-01T00:00:00.000Z');
const timeAt = (n: number) => new Date(start + n * 60_000).toISOString();

/** 一行日志，第 n 分钟的 */
const entry = (n: number, fields: object = {}) =>
  JSON.stringify({ level: 30, time: timeAt(n), msg: 'reply.end', n, ...fields });

const file = (lines: readonly string[]) => lines.map((line) => line + '\n').join('');
const entries = (from: number, to: number, fields?: object) =>
  Array.from({ length: to - from }, (_, i) => entry(from + i, fields));

/** 凑成正好 bytes 字节的一行（不含换行） */
function sized(n: number, bytes: number): string {
  const rest = bytes - Buffer.byteLength(entry(n, { pad: '' }));
  return entry(n, { pad: 'x'.repeat(rest) });
}

const numbers = (lines: readonly LogLine[]) =>
  lines.map(({ line }) => (JSON.parse(line) as { n: number }).n);

describe('翻页', () => {
  it('不给条件时是最新的 200 条，从早到晚；带上看到了哪里、第一条的时间', async () => {
    const content = file(entries(0, 500));
    const { get } = await setup(content);

    const page = await get();

    expect(numbers(page.lines)).toEqual(Array.from({ length: 200 }, (_, i) => 300 + i));
    expect(page).toMatchObject({
      before: page.lines[0]!.at,
      end: Buffer.byteLength(content),
      first: timeAt(0),
    });
    expect(page.reset).toBeUndefined();
  });

  it('翻到最早和从头往后接，都和文件一条不差：长短不一，中文和表情跨着块', async () => {
    const content = file(
      Array.from({ length: 1500 }, (_, n) => entry(n, { text: '洛璃🌙é'.repeat((n * 37) % 150) })),
    );
    expect(Buffer.byteLength(content)).toBeGreaterThan(1024 * 1024);
    const { older, newer } = await setup(content);

    expect(await older()).toEqual(linesOf(content));
    expect(await newer(0)).toEqual(linesOf(content));
  });

  it('扫到限额还没满就先回，接着取能取全', async () => {
    // 约 9 MB 不要的，只有头、中、尾各一条要的
    const filler = sized(1, 2000).replace('reply.end', 'chat.warn');
    const content = file([
      entry(1, { level: 50 }),
      ...Array<string>(2300).fill(filler),
      entry(2, { level: 50 }),
      ...Array<string>(2300).fill(filler),
      entry(3, { level: 50 }),
    ]);
    const { get, older, newer } = await setup(content);

    const page = await get({ level: 'error' });
    expect(numbers(page.lines)).toEqual([3]);
    const next = await get({ level: 'error', before: page.before! });
    expect(next.before).toBeGreaterThan(0);
    expect(linesOf(content).some(({ at }) => at === next.before)).toBe(true);

    expect(numbers(await older({ level: 'error' }))).toEqual([1, 2, 3]);
    expect(numbers(await newer(0, { level: 'error' }))).toEqual([1, 2, 3]);
    expect((await get({ level: 'error', after: 0 })).end).toBeLessThan(5 * 1024 * 1024);
  });
});

describe('接新的', () => {
  it('没有新的时是空的，位置不变；有几条给几条', async () => {
    const { file: path, get } = await setup(file(entries(0, 3)));
    const { end } = await get();

    expect(await get({ after: end })).toEqual({ lines: [], before: null, end, first: timeAt(0) });

    appendFileSync(path, file(entries(3, 5)));
    const page = await get({ after: end });
    expect(numbers(page.lines)).toEqual([3, 4]);
    expect(page.end).toBe(readFileSync(path).length);
    expect(page.reset).toBeUndefined();
  });

  it('最后一行只写了一半时不给，写全了再给', async () => {
    const line = entry(3, { text: '洛璃' });
    const half = Buffer.from(line).subarray(0, Buffer.byteLength(line) - 6);
    const whole = file(entries(0, 3));
    const { file: path, get } = await setup(whole);
    appendFileSync(path, half);

    const page = await get();
    expect(numbers(page.lines)).toEqual([0, 1, 2]);
    expect(page.end).toBe(whole.length);
    expect(await get({ after: page.end })).toMatchObject({ lines: [], end: whole.length });

    appendFileSync(path, Buffer.from(line + '\n').subarray(half.length));
    expect((await get({ after: page.end })).lines).toEqual([{ at: whole.length, line }]);
  });
});

describe('截断', () => {
  it('变小了、截断以后又长过了原来的位置：接新的时让面板重新取', async () => {
    const { file: path, get } = await setup(file(entries(0, 10)));
    const { end } = await get();

    truncateSync(path, 0);
    expect(await get({ after: end })).toEqual({ lines: [], before: null, end: 0, reset: true });

    appendFileSync(path, file(entries(100, 101)) + file([sized(101, end)]));
    const page = await get({ after: end });
    expect(page).toMatchObject({ lines: [], before: null, first: timeAt(100), reset: true });
    expect(numbers((await get()).lines)).toEqual([100, 101]);
  });

  it('文件不存在、是空的：没有日志；有了以后从头给', async () => {
    const { file: path, get } = await setup();
    const empty = { lines: [], before: null, end: 0 };

    expect(await get()).toEqual(empty);
    expect(await get({ after: 0 })).toEqual(empty);
    expect(await get({ before: 0 })).toEqual(empty);
    expect(await get({ after: 10 })).toEqual({ ...empty, reset: true });

    writeFileSync(path, '');
    expect(await get()).toEqual(empty);
    writeFileSync(path, '只写了一半');
    expect(await get()).toEqual(empty);

    writeFileSync(path, file(entries(0, 2)));
    expect(numbers((await get({ after: 0 })).lines)).toEqual([0, 1]);
  });
});

describe('筛选', () => {
  const text = '(node:1) ExperimentalWarning: 只有一行字';
  const content = file([
    entry(1, { conversationId: 'c1', replyId: 'r1' }),
    entry(2, { level: 40, msg: 'model.attempt', conversationId: 'c1', replyId: 'r2' }),
    entry(3, { level: 50, msg: 'reply.failed', conversationId: 'c2', replyId: 'r3' }),
    text,
    entry(4, { msg: 'tool.end', note: '提到了 c1 和 r1' }),
    entry(5, { level: 50, msg: 'web.error', error: 'Bad "Gateway"\n在 C:\\logs' }),
  ]);
  const found = async (params: Params) => {
    const { older, newer } = await setup(content);
    const lines = await older(params);
    expect(await newer(0, params)).toEqual(lines);
    return lines.map(({ line }) =>
      line === text ? 'text' : (JSON.parse(line) as { n: number }).n,
    );
  };

  it('级别：warn 是警告和错误，error 是仅错误；不是 JSON 的行没有级别', async () => {
    expect(await found({})).toEqual([1, 2, 3, 'text', 4, 5]);
    expect(await found({ level: 'warn' })).toEqual([2, 3, 5]);
    expect(await found({ level: 'error' })).toEqual([3, 5]);
  });
});

describe('抹密钥', () => {
  it('写进去时还不知道的密钥，给之前抹掉；搜它搜不到', async () => {
    const secrets = createSecrets();
    const { older } = await setup(file([entry(1, { error: 'key sk-new-"456" 不对' }), entry(2)]), {
      redact: secrets.redact,
    });
    expect((await older({ q: 'sk-new' })).length).toBe(1);

    secrets.add('sk-new-"456"');

    const lines = await older();
    expect(JSON.parse(lines[0]!.line)).toMatchObject({ error: 'key *** 不对' });
    for (const q of ['sk-new', 'sk-new-"456"', 's', '456']) {
      expect(JSON.stringify(await older({ q }))).not.toContain('sk-new');
    }
    expect(await older({ q: 'sk-new' })).toEqual([]);
  });

  it('特别长的一行正好切在密钥中间时，也不留半截', async () => {
    const secrets = createSecrets(['sk-0123456789']);
    const line = 'x'.repeat(64 * 1024 - 5) + 'sk-0123456789' + 'y'.repeat(200_000);
    const { older } = await setup(file([line]), { redact: secrets.redact });

    const [given] = await older();
    expect(given!.line).toBe('x'.repeat(64 * 1024 - 5) + '***yy');
  });
});

describe('接口', () => {
  it('没登录是 401，不给内容', async () => {
    const { app } = await setup(file(entries(0, 1)));

    const response = await app.request('/api/logs', { headers: { host: testHost } });

    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain('reply.end');
  });

  it.each(['before=1&after=1', `q=${'字'.repeat(201)}`])('参数不对是 400：%s', async (query) => {
    const { request } = await setup(file(entries(0, 1)));

    const response = await request(`/api/logs?${encodeURI(query)}`);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.stringContaining('请求参数不对') });
  });
});
