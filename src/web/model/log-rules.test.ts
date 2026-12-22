import { describe, expect, it } from 'vitest';
import {
  NO_FILTERS,
  buildRows,
  dayOptions,
  durationText,
  fieldsOf,
  parseLine,
  queryOf,
  sizeText,
  summaryOf,
  untilOfDay,
} from './log-rules';
import type { LogEntry, LogRow } from './log-rules';

const at = (h: number, m = 0, s = 0, day = 10) => new Date(2026, 11, day, h, m, s).toISOString();
let pos = 0;
const entry = (fields: object): LogEntry =>
  parseLine({
    at: (pos += 100),
    line: JSON.stringify({ level: 30, time: at(12), pid: 1, host: 'h', ...fields }),
  });
const warn = (fields: object = {}) =>
  entry({ level: 40, msg: 'chat.warn', error: 'boom', ...fields });

describe('解析一行', () => {
  it('错误是对象时取 message，状态码跟在前面', () => {
    const e = entry({
      level: 50,
      msg: 'reply.failed',
      conversationId: 'c1',
      replyId: 'r1',
      error: { type: 'APICallError', message: 'Rate limit', statusCode: 429 },
    });
    expect(e).toMatchObject({
      event: 'reply.failed',
      conversationId: 'c1',
      replyId: 'r1',
      reason: '429 Rate limit',
    });
  });

  it('错误是字符串、状态码在外层的也认；只有状态码的警告写 HTTP 状态码', () => {
    expect(entry({ msg: 'x', error: 'status', status: 502 }).reason).toBe('502 status');
    expect(entry({ level: 40, msg: 'model.attempt', statusCode: 429 }).reason).toBe('HTTP 429');
    expect(entry({ msg: 'web.request', status: 500 }).reason).toBeUndefined();
  });

  it('不是 JSON 的一行只有原文', () => {
    const e = parseLine({ at: 0, line: '(node:1) Warning' });
    expect(e).toMatchObject({ fields: null, line: '(node:1) Warning' });
    expect(summaryOf(e)).toEqual([]);
    expect(fieldsOf(e)).toEqual([]);
  });
});

describe('行上的关键字段', () => {
  it('耗时、大小、请求、token、重试写成好读的样子，id、pid、host、模型名不写', () => {
    const e = entry({
      msg: 'web.request',
      method: 'GET',
      path: '/api/today',
      status: 200,
      ms: 26_100,
      ip: '203.0.113.9',
      conversationId: 'c1',
      modelId: 'm',
    });
    expect(summaryOf(e)).toEqual(['GET /api/today 200', '26.1 秒']);
    expect(
      summaryOf(
        entry({
          msg: 'reply.end',
          outcome: 'completed',
          requestRetries: 1,
          streamRetries: 1,
          usage: { input: 3210, output: 45 },
        }),
      ),
    ).toEqual(['重试 2 次', '输入 3,210', '输出 45']);
    expect(summaryOf(entry({ msg: 'web.upload', bytes: 1_300_000 }))).toEqual(['1.2 MB']);
  });

  it('缓存写在输入后面，最多算到输入；详情里照原样', () => {
    const e = entry({ msg: 'reply.end', usage: { input: 1798, cacheRead: 768, output: 75 } });
    expect(summaryOf(e)).toEqual(['输入 1,798（缓存 768）', '输出 75']);
    const over = entry({ msg: 'reply.end', usage: { input: 100, cacheRead: 130 } });
    expect(summaryOf(over)).toEqual(['输入 100（缓存 100）']);
    expect(fieldsOf(over)).toContainEqual(['usage.cacheRead', '130']);
  });

  it('外部服务回了 2xx 以外的状态码时原因写 HTTP 状态码，没收到回应的照原样', () => {
    const e = entry({ msg: 'service.call', status: 429, bodyLength: 2048 });
    expect(e.reason).toBe('HTTP 429');
    expect(summaryOf(e)).toEqual(['2.0 KB']);
    expect(fieldsOf(e)).toContainEqual(['status', '429']);
    expect(entry({ msg: 'service.call', status: 302 }).reason).toBe('HTTP 302');
    expect(entry({ msg: 'service.call', status: 200 }).reason).toBeUndefined();
    expect(entry({ msg: 'service.call', error: 'network' }).reason).toBe('network');
  });

  it('监听的执行失败时原因写状态码，没有状态码时写结果', () => {
    const check = {
      msg: 'monitor.check',
      source: 3,
      service: 'qweather',
      endpoint: 'now',
      items: 0,
      new: 0,
      durationMs: 12,
    };
    const http = entry({ ...check, outcome: 'status', status: 500 });
    expect(http.reason).toBe('HTTP 500');
    expect(summaryOf(http)).not.toContain('outcome status');
    expect(fieldsOf(http)).toContainEqual(['outcome', 'status']);
    const net = entry({ ...check, outcome: 'network' });
    expect(net.reason).toBe('network');
    expect(summaryOf(net)).not.toContain('outcome network');
    expect(entry({ ...check, outcome: 'ok' }).reason).toBeUndefined();
  });

  it('worker 没给出结论时原因写 empty', () => {
    const e = entry({ level: 40, msg: 'worker.failed', a: 1, b: 2, c: 3, empty: true });
    expect(e.reason).toBe('empty');
    expect(summaryOf(e)).toEqual(['a 1', 'b 2', 'c 3']);
  });

  it('worker 的行算出来的回复 id 是派它的那次回复', () => {
    const e = entry({ msg: 'worker.end', replyId: 'w1', parentReplyId: 'r1' });
    expect(e.replyId).toBe('r1');
    expect(entry({ msg: 'reply.end', replyId: 'r1' }).replyId).toBe('r1');
  });

  it('别的事件没成功的结果写在最前面，表外字段再多也不截掉', () => {
    const e = entry({ msg: 'reply.end', a: 1, b: 2, c: 3, d: 4, outcome: 'empty' });
    expect(summaryOf(e)).toEqual(['outcome empty', 'a 1', 'b 2', 'c 3']);
  });

  it('表里没有的字段写名字和值，最多三个', () => {
    expect(summaryOf(entry({ msg: 'x', a: 1, b: 'two', c: false, d: 4 }))).toEqual([
      'a 1',
      'b two',
      'c false',
    ]);
  });

  it('已经写在错误原因里的不再写', () => {
    expect(
      summaryOf(entry({ level: 40, msg: 'x', error: 'status', status: 429, service: 'w' })),
    ).toEqual(['service w']);
  });

  it('耗时和大小的单位', () => {
    expect([durationText(340), durationText(1000), durationText(125_000)]).toEqual([
      '340 毫秒',
      '1.0 秒',
      '2 分 5 秒',
    ]);
    expect([sizeText(900), sizeText(2048)]).toEqual(['900 B', '2.0 KB']);
  });
});

it('详情的字段：嵌套的对象展开，级别、时间、事件名和错误原因不重复', () => {
  const e = entry({
    level: 50,
    msg: 'reply.failed',
    error: { message: 'bad', type: 'E' },
    usage: { input: 1 },
    ids: [1, 2],
  });
  expect(fieldsOf(e)).toEqual([
    ['pid', '1'],
    ['host', 'h'],
    ['error.type', 'E'],
    ['usage.input', '1'],
    ['ids', '[1,2]'],
  ]);
});

describe('合并连着的相同警告和错误', () => {
  const none = new Set<number>();
  const build = (entries: LogEntry[], o: Partial<Parameters<typeof buildRows>[1]> = {}) =>
    buildRows(entries, { complete: false, anchors: none, expanded: none, ...o });
  const kinds = (rows: LogRow[]) =>
    rows.map((r) => (r.kind === 'group' ? `group×${r.entries.length}` : r.kind));

  it('事件名、原因、会话都一样的才并；普通级别的不并', () => {
    const list = [
      warn(),
      warn(),
      warn({ error: 'other' }),
      warn({ conversationId: 'c1' }),
      warn({ conversationId: 'c2' }),
      entry({ msg: 'tool.end' }),
      entry({ msg: 'tool.end' }),
    ];
    expect(kinds(build(list).rows)).toEqual(['group×2', 'line', 'line', 'line', 'line', 'line']);
  });

  it('外部服务、监听的失败：服务、接口、监听来源不一样的不并', () => {
    const call = (fields: object = {}) =>
      entry({
        level: 40,
        msg: 'service.call',
        service: 'a',
        endpoint: 'now',
        status: 502,
        ...fields,
      });
    expect(
      kinds(build([call(), call(), call({ service: 'b' }), call({ endpoint: 'daily' })]).rows),
    ).toEqual(['group×2', 'line', 'line']);
    const check = (source: number) =>
      entry({ level: 40, msg: 'monitor.check', service: 'a', source, outcome: 'network' });
    expect(kinds(build([check(1), check(1), check(2)]).rows)).toEqual(['group×2', 'line']);
  });

  it('旧日志里这两种失败是普通级别：照旧写出原因，不并', () => {
    const list = [
      entry({ msg: 'service.call', service: 'a', status: 502 }),
      entry({ msg: 'monitor.check', source: 1, outcome: 'network' }),
    ];
    expect(list.map((e) => e.reason)).toEqual(['HTTP 502', 'network']);
    expect(kinds(build(list).rows)).toEqual(['line', 'line']);
  });

  it('只看这次回复时不写「已到最早的日志」', () => {
    const list = [warn()];
    expect(kinds(build(list, { complete: true, replyOnly: true }).rows)).toEqual(['day', 'line']);
  });

  it('换日的地方分开并放日期；取完了才在最上面放日期和「已到最早的日志」', () => {
    const list = [warn({ time: at(23, 59, 0, 9) }), warn({ time: at(0, 1, 0, 10) })];
    expect(kinds(build(list).rows)).toEqual(['line', 'day', 'line']);
    expect(kinds(build(list, { complete: true }).rows)).toEqual([
      'end',
      'day',
      'line',
      'day',
      'line',
    ]);
  });

  it('往前取到、往后来了新的以后，还是同一组：键不变，展开着的不收起', () => {
    const [a, b, c, d] = [warn(), warn(), warn(), warn()] as [
      LogEntry,
      LogEntry,
      LogEntry,
      LogEntry,
    ];
    const first = build([b, c]);
    const head = first.rows[0]!;
    const next = build([a, b, c, d], { anchors: first.anchors, expanded: new Set([b.at]) });
    expect(next.rows[0]).toMatchObject({ kind: 'group', key: head.key, open: true });
    expect(kinds(next.rows)).toEqual(['group×4', 'line', 'line', 'line', 'line']);
  });

  it('能并的只剩一条时用的就是组的键，取回更早的并成一组以后键不变', () => {
    const [a, b] = [warn(), warn()] as [LogEntry, LogEntry];
    const first = build([b, entry({ msg: 'tool.end' })]);
    const next = build([a, b], { anchors: first.anchors });
    expect(next.rows[0]).toMatchObject({ kind: 'group', key: first.rows[0]!.key });
  });
});

describe('筛选换成查询条件', () => {
  it('默认什么都不带；选了某天只要第二天零点以前的', () => {
    expect(queryOf(NO_FILTERS, null)).toEqual({});
    expect(
      queryOf(
        { level: 'warn', conversationId: 'c1', date: '2026-12-31', q: ' 429 ', routine: true },
        null,
      ),
    ).toEqual({
      level: 'warn',
      conversationId: 'c1',
      until: new Date(2027, 0, 1).toISOString(),
      q: '429',
      routine: true,
    });
    expect(untilOfDay('2026-12-10')).toBe(new Date(2026, 11, 11).toISOString());
  });

  it('只看这次回复时常规事件一律带上', () => {
    expect(queryOf(NO_FILTERS, 'r1')).toEqual({ replyId: 'r1', routine: true });
  });

  it('日期从今天往前列到第一条日志那天', () => {
    const now = new Date(2026, 11, 10, 8).getTime();
    expect(dayOptions(at(23, 0, 0, 8), now).map((o) => o.label)).toEqual(['今天', '昨天', '12-08']);
    expect(dayOptions(undefined, now)).toEqual([]);
  });
});
