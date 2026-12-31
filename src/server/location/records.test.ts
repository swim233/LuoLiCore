import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { locationToolNames } from '../tool-names.js';
import type { LocationPoint } from '../types.js';
import { call, cleanUp, dispatch, namesOf, outputsOf, plain, say } from '../worker/test-workers.js';
import {
  noRecordsText,
  recordsDescription,
  recordsErrors,
  recordsQueriedText,
} from './records-texts.js';
import { day, group, ownerChat, resultsIn, setup, spot, web } from './test-location.js';

// 她逐条查上报的点的工具（ADR-0041）。经真的服务装配、mock 模型（见 test-location.ts）。审定的句子不在这里照抄。坐标、地点名都是
// 编的，现在是 2026-12-01 周二 10:00（t0）

let originalTz: string | undefined;
beforeEach(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterEach(async () => {
  await cleanUp();
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const records = 'get_raw_location_history';
const recall = 'get_location_history';
type Query = { from: string; to?: string };
const ask = (...queries: Query[]) => call(...queries.map((q): [string, Query] => [records, q]));

/** 11 月几日几点几分（几秒），1 日是 12 月的 */
const time = (text: string) => {
  const [date, hours, minutes, seconds = 0] = text.split(/[ :]/).map(Number) as number[];
  return new Date(2026, date === 1 ? 11 : 10, date, hours, minutes, 0, seconds * 1000);
};
let ids = 0;
const seen = (when: string, more: object = {}) =>
  ({
    id: `r${++ids}`,
    at: time(when).toISOString(),
    ...spot,
    accuracy: 20,
    reason: 'scheduled',
    ...more,
  }) as LocationPoint;

type Setup = Awaited<ReturnType<typeof setup>>;
/** 照这些依次各问一次，每次一个回复，返回她看到的结果 */
async function answers({ round, model }: Setup, count: number): Promise<string[]> {
  const results: string[] = [];
  for (let n = 0; n < count; n++) {
    await round();
    results.push(String(resultsIn(model.doStreamCalls.at(-1)).at(-1)));
  }
  return results;
}
const each = (queries: Query[]) => queries.flatMap((query) => [ask(query), say('好')]);
/** 最近一次回复里各次调用的结果或报错 */
const lastOutputs = async ({ store }: Setup) => outputsOf((await store.list()).at(-1)!);

describe('结果', () => {
  it('一个点一行，照取得的先后，每天前面写日期；同一处的不合并；写明怎么触发的，地点照此刻的名字、删掉的写明', async () => {
    let asked = 0;
    const s = await setup({
      points: [],
      address: async () => {
        asked++;
        return { road: '某某路' };
      },
      main: each([{ from: '2026-11-28', to: '2026-12-01' }, { from: '2026-11-29' }]),
    });
    const home = await s.mark('家');
    const shop = await s.mark('店');
    await s.report(
      seen('1 09:00'),
      seen('1 09:00'),
      seen('30 09:30', { reason: 'leave', placeId: shop.id }),
      seen('30 09:00', { reason: 'enter', placeId: shop.id }),
      seen('30 08:05', { reason: 'leave', placeId: home.id }),
      seen('30 00:00', { reason: 'enter', placeId: home.id, latitude: 72.25, longitude: -134.5 }),
      seen('28 23:59', { reason: 'requested', accuracy: 1234.5 }),
    );
    await s.api('PUT', `/places/${home.id}`, { ...spot, name: '新\n家' });
    await s.api('DELETE', `/places/${shop.id}`);

    const [text, none] = await answers(s, 2);
    expect(text!.split('\n')).toEqual([
      '用户的手机在 2026-11-28 至 2026-12-01 上报的位置记录，共 7 条：',
      '11-28 周六',
      '23:59  78.3457,134.5679  误差 1235 米  查询时上报',
      '11-30 周一',
      '00:00  72.2500,-134.5000  误差 20 米  进入「新 家」',
      '08:05  78.3457,134.5679  误差 20 米  离开「新 家」',
      '09:00  78.3457,134.5679  误差 20 米  进入已删除的地点',
      '09:30  78.3457,134.5679  误差 20 米  离开已删除的地点',
      '12-01 周二',
      '09:00  78.3457,134.5679  误差 20 米  定时上报',
      '09:00  78.3457,134.5679  误差 20 米  定时上报',
    ]);
    expect(none).toBe(noRecordsText);
    expect(asked).toBe(0);
  });

  it('只写日期的含那一整天，写到几点几分的含那一分钟；没写结束的到那天结束；结束可以晚于现在', async () => {
    // 误差当编号用
    const at = ['29 23:59:59.999', '30 00:00', '30 14:59:59.999', '30 15:00', '30 18:00:59.999'];
    const later = ['30 18:01', '30 23:59:59.999', '1 00:00'];
    const cases: Array<[Query, range: string, points: number[]]> = [
      [{ from: '2026-11-30' }, '2026-11-30', [2, 3, 4, 5, 6, 7]],
      [
        { from: '2026-11-30 15:00', to: '2026-11-30 18:00' },
        '2026-11-30 15:00 至 2026-11-30 18:00',
        [4, 5],
      ],
      [{ from: '2026-11-30 15:00' }, '2026-11-30 15:00 至 2026-11-30 23:59', [4, 5, 6, 7]],
      [
        { from: '2026-11-29', to: '2026-11-30 14:59' },
        '2026-11-29 00:00 至 2026-11-30 14:59',
        [1, 2, 3],
      ],
      [{ from: '2026-11-30', to: '2026-12-05' }, '2026-11-30 至 2026-12-05', [2, 3, 4, 5, 6, 7, 8]],
    ];
    const s = await setup({ points: [], main: each(cases.map(([query]) => query)) });
    await s.report(...[...at, ...later].map((when, n) => seen(when, { accuracy: n + 1 })));
    const found = (await answers(s, cases.length)).map((text) => [
      /在 (.+) 上报/.exec(text)?.[1],
      [...text.matchAll(/误差 (\d+) 米/g)].map(([, n]) => Number(n)),
    ]);
    expect(found).toEqual(cases.map(([, range, points]) => [range, points]));
  });
});

describe('报错、次数', () => {
  it('不对的说清楚，不算次数；正好 7 天、正好 30 天以前的查得到；一次回复最多 3 次，和历史位置各算各的，下一次重新数', async () => {
    const bad: Array<[Query, string]> = [
      [{ from: '昨天' }, recordsErrors.badTime],
      [{ from: '2026-02-30' }, recordsErrors.badTime],
      [{ from: '2026-11-30', to: '2026-11-30 24:00' }, recordsErrors.badTime],
      [{ from: '2026-11-30 15:00', to: '2026-11-30 14:59' }, recordsErrors.reversed],
      [{ from: '2026-12-01 10:01' }, recordsErrors.future],
      [{ from: '2026-11-24', to: '2026-12-01' }, recordsErrors.tooLong],
      [{ from: '2026-11-24 09:00', to: '2026-12-01 09:01' }, recordsErrors.tooLong],
      [{ from: '2026-11-01 09:59' }, recordsErrors.tooOld(30, true)],
    ];
    const good: Query[] = [
      { from: '2026-11-25', to: '2026-12-01' },
      { from: '2026-11-24 09:00', to: '2026-12-01 09:00' },
      { from: '2026-11-01 10:00' },
    ];
    const s = await setup({
      main: [
        ask(...bad.map(([query]) => query), ...good, good[0]!),
        call([recall, { from: '2026-12-01' }]),
        say('好'),
        ask(good[0]!),
      ],
    });
    await s.round();
    const outputs = await lastOutputs(s);
    expect(outputs.slice(0, bad.length)).toEqual(bad.map(([, error]) => error));
    const rest = outputs.slice(bad.length);
    expect(rest.map((output) => typeof output)).toEqual([
      ...good.map(() => 'object'),
      'string',
      'object',
    ]);
    expect(rest[good.length]).toBe(recordsErrors.tooManyQueries);
    await s.round();
    expect(JSON.stringify(await lastOutputs(s))).toContain(recordsQueriedText);
  });

  it('超过 300 条时说有几条，不截断，不算次数；正好 300 条的全给', async () => {
    const all = { from: '2026-11-30' };
    const s = await setup({
      points: [],
      main: [ask(all, all, all, { ...all, to: '2026-11-30 04:59' }), say('好')],
    });
    await s.report(
      ...Array.from({ length: 301 }, (_, n) => seen(`30 ${Math.floor(n / 60)}:${n % 60}`)),
    );
    await s.round();
    const results = resultsIn(s.model.doStreamCalls[1]) as string[];
    expect(results.slice(0, 3)).toEqual(Array(3).fill(recordsErrors.tooManyPoints(301)));
    expect(results[3]!.match(/定时上报/g)).toHaveLength(300);
  });
});

describe('什么时候给', () => {
  const given = (request: Parameters<typeof namesOf>[0]) => namesOf(request).includes(records);

  it('只在用户自己的会话里，群聊、别人的私聊的请求里都没有；30 天内没有上报过、清空以后没有，还有历史时也没有；worker 没有', async () => {
    const own = await setup({ place: ownerChat });
    expect(given(await own.round())).toBe(true);
    const other = { platform: 'telegram', platformConversationId: '2002' };
    for (const place of [group, other]) {
      const { prompt, tools } = await (await setup({ place })).round();
      expect(tools!.length).toBeGreaterThan(0);
      const body = JSON.stringify({ prompt, tools });
      for (const name of [records, ...locationToolNames]) expect(body).not.toContain(name);
    }
    // 不知道是哪个会话时
    const { disabled } = own.service.toolbox!.forReply();
    expect(disabled).toEqual(expect.arrayContaining([...locationToolNames]));
    expect(given(await (await setup({ points: [] })).round())).toBe(false);

    own.service.location.start();
    own.clock.advance(31 * day);
    const late = namesOf(await own.round());
    expect([late.includes(recall), late.includes(records)]).toEqual([true, false]);

    const { round, requests, api } = await setup({
      place: web,
      main: [dispatch({ instructions: '查甲' })],
      env: { LUOLI_WORKER: 'on' },
    });
    await round();
    expect([given(requests().main[0]), given(requests().workers[0])]).toEqual([true, false]);
    await api('DELETE', '/points');
    expect(given(await round())).toBe(false);
  });

  it('回复途中 owner 换了人：不给，也不说有没有记录；下一次回复没有这个工具', async () => {
    const s: Setup = await setup({
      place: ownerChat,
      tools: [plain('hand_over', () => s.patch({ LUOLI_TELEGRAM_OWNER: '2002' }))],
      main: [call(['hand_over', {}]), ask({ from: '2026-12-01' }), say('好')],
    });
    expect(given(await s.round())).toBe(true);
    expect((await lastOutputs(s)).at(-1)).toBe(recordsErrors.refused);
    expect(given(await s.round())).toBe(false);
  });

  it('这一次没有查询历史位置的工具时，说明和报错里都不提它', async () => {
    const old = { from: '2026-10-01' };
    const s = await setup({ main: each([old, old]) });
    const about = (request: Awaited<ReturnType<Setup['round']>>) => {
      const found = request.tools!.find(({ name }) => name === records);
      return found && 'description' in found ? found.description : undefined;
    };
    expect(about(await s.round())).toBe(recordsDescription(true));
    expect((await lastOutputs(s)).at(-1)).toContain(recall);
    await s.patch({ LUOLI_TOOL_GET_LOCATION_HISTORY: false });
    const without = about(await s.round());
    expect(without).toBe(recordsDescription(false));
    for (const text of [without, (await lastOutputs(s)).at(-1)]) expect(text).not.toContain(recall);
    // 插件在回复前去掉的也算
    const where = { conversationId: s.id, replyId: 'r', removedTools: [recall] };
    await s.patch({ LUOLI_TOOL_GET_LOCATION_HISTORY: true });
    await expect(s.service.location.records(where, old)).rejects.toThrow(
      recordsErrors.tooOld(30, false),
    );
  });
});

describe('隐私', () => {
  it('结果只在这一次回复里：历史里、以后的回复里只有那一句；坐标、地点名、几点几分不进日志', async () => {
    const s = await setup({
      points: [],
      main: [ask({ from: '2026-11-30' }), say('好'), say('好')],
    });
    const place = await s.mark('秘密基地');
    await s.report(seen('30 21:47', { reason: 'enter', placeId: place.id }));
    await s.round();
    const secrets = ['秘密基地', '78.3', '134.5', '21:47', time('30 21:47').toISOString()];
    const [shown] = resultsIn(s.model.doStreamCalls[1]) as string[];
    for (const secret of secrets.slice(0, 4)) expect(shown).toContain(secret);

    const later = await s.round();
    const stored = JSON.stringify(await s.store.list());
    // 末尾那一块另有地点名和上报时间，这里只看工具的结果
    for (const text of [JSON.stringify(resultsIn(later)), stored]) {
      expect(text).toContain(recordsQueriedText);
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
    const queried = s.service.entries.filter(({ msg }) => msg === 'location.records_queried');
    expect(queried.map(({ fields }) => fields)).toEqual([
      { conversationId: s.id, days: 1, points: 1 },
    ]);
    const logs = JSON.stringify(s.service.entries);
    for (const secret of secrets) expect(logs).not.toContain(secret);
  });
});
