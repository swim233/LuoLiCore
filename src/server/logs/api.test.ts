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

  it.each([
    ['块的边界正好落在换行的前后', 1023],
    ['块的边界落在一行中间', 999],
    ['一行比一块还长', 65_000],
  ])('%s', async (_, bytes) => {
    const lines = Array.from({ length: 400_000 / bytes + 3 }, (_, n) => sized(n, bytes));
    // 头上、末尾多一个字节：边界跟着错开一位
    for (const content of [file(lines), '\n' + file(lines), file(lines) + '\n']) {
      const { older, newer } = await setup(content);
      expect(await older()).toEqual(linesOf(content));
      expect(await newer(0)).toEqual(linesOf(content));
    }
  });

  it('空行不给，在开头、中间、末尾都一样', async () => {
    const content = `\n\n${entry(1)}\n\n\n${entry(2)}\n\n`;
    const { older, newer } = await setup(content);

    expect(numbers(await older())).toEqual([1, 2]);
    expect(numbers(await newer(0))).toEqual([1, 2]);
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

  it('特别长的一行只给开头 64 KB，前后的行照常', async () => {
    const long = entry(2, { text: '长'.repeat(2_000_000) });
    const content = file([entry(1), long, entry(3)]);
    const { older, newer } = await setup(content);
    const expected = linesOf(content);

    for (const lines of [await older(), await newer(0)]) {
      expect(lines.map(({ at }) => at)).toEqual(expected.map(({ at }) => at));
      expect(lines[0]).toEqual(expected[0]);
      expect(lines[2]).toEqual(expected[2]);
      const { line } = lines[1]!;
      expect(long.startsWith(line)).toBe(true);
      expect(Buffer.byteLength(line)).toBeGreaterThan(64 * 1024 - 4);
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(64 * 1024);
    }
    // 当作不是 JSON 的行：没有级别
    expect(numbers(await older({ level: 'warn' }))).toEqual([]);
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

  it('超过 200 条时先给最前面的 200 条，接着取不漏', async () => {
    const { file: path, get } = await setup(file(entries(0, 3)));
    const { end } = await get();
    appendFileSync(path, file(entries(3, 453)));

    const page = await get({ after: end });
    expect(numbers(page.lines)).toEqual(Array.from({ length: 200 }, (_, i) => 3 + i));
    const next = await get({ after: page.end });
    expect(numbers(next.lines)[0]).toBe(203);
    expect(numbers((await get({ after: next.end })).lines).at(-1)).toBe(452);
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

  it('往前翻的位置不作数了：当作没有更早的，不给错位的行', async () => {
    const { file: path, get } = await setup(file(entries(0, 500)));
    const { before } = await get();
    truncateSync(path, 0);
    appendFileSync(path, file(entries(600, 602)));

    expect(await get({ before: before! })).toMatchObject({ lines: [], before: null });
    expect(await get({ before: 5 })).toMatchObject({ lines: [], before: null });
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

  it('读的时候文件被截断、在长，都不出错', async () => {
    // 抹密钥的那一步是读到一行时调用的，借它在读的中途动文件
    let during: (() => void) | undefined;
    const {
      file: path,
      get,
      older,
    } = await setup(file(entries(0, 5000)), {
      redact: (text) => {
        const run = during;
        during = undefined;
        run?.();
        return text;
      },
    });
    const { end } = await get();

    during = () => appendFileSync(path, file(entries(5000, 5010)));
    expect(numbers((await get()).lines).at(-1)).toBe(4999);

    during = () => writeFileSync(path, file(entries(7000, 7003)));
    expect(numbers(await older({ q: '7' }))).toEqual([7000, 7001, 7002]);

    writeFileSync(path, file(entries(0, 5000)));
    during = () => truncateSync(path, 0);
    expect(await get({ after: end })).toMatchObject({ lines: [], end: 0, reset: true });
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

  it('会话、回复按字段比，不在文字里找', async () => {
    expect(await found({ conversationId: 'c1' })).toEqual([1, 2]);
    expect(await found({ replyId: 'r1' })).toEqual([1]);
    expect(await found({ conversationId: 'c' })).toEqual([]);
  });

  it('按回复筛时，它派的 worker 的请求、重试、工具一起给', async () => {
    const worker = (replyId: string, parentReplyId: string) => ({ replyId, parentReplyId });
    const lines: object[] = [{ msg: 'model.attempt', replyId: 'r1' }];
    for (const w of ['w1', 'w2']) {
      lines.push(
        { msg: 'worker.start', ...worker(w, 'r1') },
        { level: 40, msg: 'model.attempt', willRetry: true, ...worker(w, 'r1') },
        { msg: 'model.attempt', ...worker(w, 'r1') },
        { msg: 'tool.end', ...worker(w, 'r1') },
        { msg: 'worker.end', ...worker(w, 'r1') },
      );
    }
    const mine = lines.length;
    lines.push({ msg: 'reply.end', replyId: 'r2' }, { msg: 'worker.end', ...worker('w3', 'r2') });
    const { older } = await setup(file(lines.map((fields, n) => entry(n, fields))));
    const got = await older({ replyId: 'r1' });
    expect(got.map(({ line }) => (JSON.parse(line) as { n: number }).n)).toEqual(
      Array.from({ length: mine }, (_, n) => n),
    );
  });

  it('时刻：只要这之前的，不含正好这一刻的；没有时间的行不给', async () => {
    expect(await found({ until: timeAt(4) })).toEqual([1, 2, 3]);
    expect(await found({ until: '2026-12-01T08:03:00+08:00' })).toEqual([1, 2]);
    expect(await found({ until: timeAt(0) })).toEqual([]);
  });

  it('搜索：不分大小写，在原文里找，不是 JSON 的行也找', async () => {
    expect(await found({ q: 'EXPERIMENTALwarning' })).toEqual(['text']);
    expect(await found({ q: '提到了' })).toEqual([4]);
    expect(await found({ q: '"level":50' })).toEqual([3, 5]);
    expect(await found({ q: '没有这个词' })).toEqual([]);
  });

  it('搜索：引号、换行、反斜杠照详情里看到的写也找得到', async () => {
    expect(await found({ q: 'bad "gateway"' })).toEqual([5]);
    expect(await found({ q: '"Gateway"\n在' })).toEqual([5]);
    expect(await found({ q: 'C:\\logs' })).toEqual([5]);
  });

  it('几个条件一起：都符合的才给', async () => {
    expect(await found({ level: 'warn', conversationId: 'c1' })).toEqual([2]);
    expect(await found({ level: 'warn', until: timeAt(5), q: 'reply' })).toEqual([2, 3]);
    expect(await found({ level: 'error', conversationId: 'c1' })).toEqual([]);
    expect(await found({ q: '只有一行字', level: 'warn' })).toEqual([]);
  });

  it('常规事件：没失败的默认不给，失败的、警告以上的照给；要了就都给', async () => {
    const hidden = [
      { msg: 'telegram.ignored', chatId: '-100' },
      { msg: 'web.request', status: 200 },
      { msg: 'web.request', status: 304 },
      { msg: 'service.call', status: 200, bodyLength: 10 },
      { msg: 'monitor.check', outcome: 'ok' },
    ];
    const shown = [
      { msg: 'telegram.ignored', level: 40 },
      { msg: 'web.request', status: 404 },
      { msg: 'web.request', status: 500 },
      // 外部服务回了状态码的失败只记状态码；要求跳转的也是失败
      { msg: 'service.call', status: 429, bodyLength: 10 },
      { msg: 'service.call', status: 302, bodyLength: 0 },
      { msg: 'service.call', error: 'network' },
      { msg: 'monitor.check', outcome: 'network' },
      { msg: 'monitor.check', outcome: 'status', status: 502 },
      { msg: 'web.start' },
    ];
    const all = [...hidden, ...shown].map((fields, n) => entry(n, fields));
    const { older } = await setup(file(all));

    expect(numbers(await older())).toEqual(shown.map((_, i) => hidden.length + i));
    expect(await older({ routine: true })).toHaveLength(all.length);
    expect(numbers(await older({ level: 'warn' }))).toEqual([hidden.length]);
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

  it('响应不许缓存', async () => {
    const { request } = await setup(file(entries(0, 1)));

    expect((await request('/api/logs')).headers.get('cache-control')).toBe('no-store');
  });

  it.each([
    'before=1&after=1',
    'before=-1',
    'after=1.5',
    'before=',
    'after=abc',
    'before=99999999999999999999',
    'until=昨天',
    'level=info',
    'routine=1',
    'conversationId=',
    `q=${'字'.repeat(201)}`,
  ])('参数不对是 400：%s', async (query) => {
    const { request } = await setup(file(entries(0, 1)));

    const response = await request(`/api/logs?${encodeURI(query)}`);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.stringContaining('请求参数不对') });
  });

  it('搜索的字最长 200', async () => {
    const { get } = await setup(file(entries(0, 1)));

    expect((await get({ q: '字'.repeat(200) })).lines).toEqual([]);
  });

  it('读成功的不记请求日志，失败的记，别的接口照记', async () => {
    const { app, request, entries: logged } = await setup(file(entries(0, 1)));

    await request('/api/logs?level=warn');
    await request('/api/logs?level=info');
    await app.request('/api/logs', { headers: { host: testHost } });
    await request('/api/health');

    expect(
      logged
        .filter((e) => e.msg === 'web.request')
        .map(({ fields }) => [fields.path, fields.status]),
    ).toEqual([
      ['/api/logs', 400],
      ['/api/logs', 401],
      ['/api/health', 200],
    ]);
  });
});
