import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAll, sleep, waitUntil } from '../test-kit.js';
import type { LocationPoint } from '../types.js';
import { call, cleanUp, dispatch, namesOf, outputsOf, say } from '../worker/test-workers.js';
import { workerHas } from '../worker/service.js';
import {
  historyDescription,
  historyErrors,
  historyQueriedText,
  noHistoryText,
} from './history-texts.js';
import {
  both,
  cityService,
  day,
  group,
  ownerChat,
  resultsIn,
  second,
  setup,
  web,
  type Place,
} from './test-location.js';

// 她查用户到过哪里的工具（ADR-0041）。经真的服务装配、mock 模型（见 test-location.ts），高德是假的查地名的函数。
// 从点算停留见 stays.test.ts，存和清空见 history.test.ts。审定的句子不在这里照抄。现在是 2026-12-01 周二 10:00（t0）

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

const recall = 'get_location_history';
const query = (input: object) => call([recall, input]);
/** 编的一处，往北 meters 米。整数部分大于 59，查有没有漏出去时不会撞上时间戳里的秒数 */
const north = (meters: number) => ({ latitude: 72.25 + meters / 111_195, longitude: 134.25 });
const kmNorth = (latitude: number) => Math.round(((latitude - 72.25) * 111_195) / 1000);

/** 11 月几日几点几分（1 日是 12 月的） */
const time = (text: string) => {
  const [date, hours, minutes] = text.split(/[ :]/).map(Number) as [number, number, number];
  return new Date(2026, date === 1 ? 11 : 10, date, hours, minutes).toISOString();
};
let ids = 0;
const seen = (when: string, meters: number, more: object = {}) =>
  ({
    id: `h${++ids}`,
    at: time(when),
    ...north(meters),
    accuracy: 20,
    reason: 'scheduled',
    ...more,
  }) as LocationPoint;

type Ask = NonNullable<NonNullable<Parameters<typeof setup>[0]>['address']>;
/** 假的高德：照往北多少公里给地名，记下问过的坐标 */
function maps(name: (km: number) => object | undefined = (km) => ({ road: `${km} 公里路` })) {
  const asked: Array<{ latitude: number; longitude: number }> = [];
  const address: Ask = async ({ latitude, longitude }) => {
    asked.push({ latitude, longitude });
    return name(kmNorth(latitude));
  };
  return { asked, address };
}

/** 标好两个地点再上报：11 月 28 日周六到 12 月 1 日周二 */
async function lived(options: Parameters<typeof setup>[0] = {}) {
  const s = await setup({ points: [], ...options });
  const home = await s.mark('家', north(0));
  const work = await s.mark('公司', north(5000));
  await s.report(
    seen('28 07:30', 0),
    seen('28 08:10', 160, { reason: 'leave', placeId: home.id }),
    seen('28 08:35', 5100, { reason: 'enter', placeId: work.id }),
    seen('28 13:00', 5000),
    seen('28 18:05', 5160, { reason: 'leave', placeId: work.id }),
    seen('28 19:00', 9000),
    seen('28 21:00', 9010, { accuracy: 15 }),
    seen('28 21:40', 100, { reason: 'enter', placeId: home.id }),
    seen('29 02:10', 0),
    seen('29 08:05', 160, { reason: 'leave', placeId: home.id }),
    seen('1 09:30', 0),
  );
  /** 查一次，返回她看到的结果 */
  const results = () => s.model.doStreamCalls.flatMap((request) => resultsIn(request));
  return { ...s, home, work, results };
}

describe('结果', () => {
  it('一天一行：标记的地点带引号，没有标记的现查地名；推算的时间写约；几天没有记录的并成一行；说明只写用到的', async () => {
    const { address, asked } = maps(() => ({
      province: '某省',
      city: '某市',
      district: '某区',
      road: '某某路',
    }));
    const { round, results } = await lived({
      address,
      main: [
        query({ from: '2026-11-28', to: '2026-12-01' }),
        say('好'),
        query({ from: '2026-11-28' }),
        say('好'),
      ],
    });
    await round();
    const [first] = results() as string[];
    expect(first!.split('\n').slice(0, 4)).toEqual([
      '用户在 2026-11-28 至 2026-12-01 的位置记录：',
      '11-28 周六：07:30 以前无记录；「家」约 07:30–08:10；「公司」08:35–18:05；某省 某市 某区 某某路 约 19:00–21:00；「家」21:40 起',
      '11-29 周日：「家」至 08:05；08:05 以后无记录',
      '11-30 周一：无记录',
    ]);
    expect(first!.split('\n').slice(4)).toEqual([
      '12-01 周二：09:30 以前无记录；「家」约 09:30 起',
      expect.stringMatching(/^带引号的.*「约」.*「无记录」/) as string,
    ]);
    // 发出去的坐标约 10 米
    expect(asked).toEqual([{ latitude: 72.331, longitude: 134.25 }]);

    await round();
    const second = String(results().at(-1));
    expect(second.split('\n')[0]).toBe('用户在 2026-11-28 的位置记录：');
    expect(second.split('\n')).toHaveLength(3);
  });

  it('没有推算的、没有记录的、标记的时，不写那几句说明；一条都没有时只有一句', async () => {
    const { address } = maps();
    const s = await setup({
      points: [],
      address,
      main: [
        query({ from: '2026-11-29' }),
        query({ from: '2026-11-30' }),
        query({ from: '2026-11-26' }),
        say('好'),
      ],
    });
    const home = await s.mark('家', north(0));
    const at = (when: string) => seen(when, 0);
    await s.report(
      seen('28 23:00', 0, { reason: 'enter', placeId: home.id }),
      ...['29 04:00', '29 09:00', '29 14:00', '29 19:00', '30 00:00', '30 05:00'].map(at),
      seen('30 08:00', 0, { reason: 'leave', placeId: home.id }),
      ...[9, 11, 13, 15, 17, 19, 21, 23].map((hours) => seen(`30 ${hours}:30`, hours * 1000)),
      seen('1 01:00', 0),
    );
    await s.round();
    const [whole, travel, none] = resultsIn(s.model.doStreamCalls.at(-1)) as string[];
    expect(whole!.split('\n')).toEqual([
      '用户在 2026-11-29 的位置记录：',
      '11-29 周日：「家」00:00–24:00',
      expect.stringMatching(/^带引号的[^「]*$/) as string,
    ]);
    expect(travel).toContain('：「家」至 08:00；9 公里路 约 09:30；11 公里路 约 11:30；');
    expect(travel).not.toContain('无记录');
    expect(none).toBe(noHistoryText);
  });

  it('从昨晚到现在一直在家：今天的写 00:00 起，不写到几点', async () => {
    const s = await setup({ points: [], main: [query({ from: '2026-12-01' }), say('好')] });
    const { id: placeId } = await s.mark('家', north(0));
    await s.report(
      seen('30 22:00', 0, { reason: 'enter', placeId }),
      seen('1 03:00', 0),
      seen('1 08:00', 0),
    );
    await s.round();
    const [text] = resultsIn(s.model.doStreamCalls.at(-1)) as string[];
    expect(text!.split('\n')[1]).toBe('12-01 周二：「家」00:00 起');
  });

  it('相邻两条同一处的并成一条：同名的，和在门口进出几分钟的；出去过一阵的照写', async () => {
    const { address } = maps((km) => ({ road: km < 20 ? '长路' : '别的路' }));
    const s = await setup({
      points: [],
      address,
      main: [query({ from: '2026-11-30' }), say('好')],
    });
    const { id: placeId } = await s.mark('家', north(0));
    const enter = { reason: 'enter', placeId };
    const leave = { reason: 'leave', placeId };
    await s.report(
      seen('30 08:00', 0, enter),
      seen('30 09:00', 160, leave),
      seen('30 09:30', 100, enter),
      seen('30 10:00', 160, leave),
      seen('30 10:31', 100, enter),
      seen('30 11:00', 160, leave),
      seen('30 12:00', 9000),
      seen('30 13:00', 11_000),
      seen('30 14:00', 30_000),
    );
    await s.round();
    expect(resultsIn(s.model.doStreamCalls.at(-1))[0]).toContain(
      '；「家」08:00–10:00；「家」10:31–11:00；长路 约 12:00–13:00；别的路 约 14:00；',
    );
  });

  it('要坐标时每处后面写上，取精度最好的点的；地点改了名字照新的写，换行压成空格', async () => {
    const { address } = maps();
    const s = await lived({
      address,
      main: [query({ from: '2026-11-28', coordinates: true }), say('好')],
    });
    await s.api('PUT', `/places/${s.work.id}`, { name: '新\n公司', ...north(5000) });
    await s.api('DELETE', `/places/${s.home.id}`);
    await s.round();
    const [text] = resultsIn(s.model.doStreamCalls.at(-1)) as string[];
    expect(text).toContain('；「新 公司」（纬度 72.2959，经度 134.2500）08:35–18:05；');
    expect(text).toContain('；9 公里路（纬度 72.3310，经度 134.2500）约 19:00–21:00；');
    expect(text).toContain('；0 公里路（纬度 72.2500，经度 134.2500）约 07:30–08:10；');
  });
});

describe('现查地名', () => {
  it('相隔 100 米以内的只查一次；一次最多 20 处，待得最久的先查；查不到的写明几处；同一次回复里查到过的接着用', async () => {
    const { address, asked } = maps((km) => (km === 40 ? undefined : { road: `${km} 公里路` }));
    const range = { from: '2026-11-29', to: '2026-11-30' };
    const {
      round,
      report,
      model,
      store,
      service,
      id: conversationId,
    } = await setup({
      points: [],
      address,
      main: [query(range), query(range), say('好')],
    });
    // 22 处各一个点，第 21 处另外待了两小时，第 22 处查不到；第二天又去了第 1 处的旁边
    await report(
      ...Array.from({ length: 20 }, (_, n) => seen(`29 ${n}:00`, (n + 1) * 1000)),
      seen('29 20:00', 21_000),
      seen('29 22:00', 21_000),
      seen('29 22:30', 40_000),
      seen('30 00:30', 1090),
      seen('30 01:30', 1090),
    );
    await round();
    const km = (list = asked) => list.map(({ latitude }) => kmNorth(latitude));
    // 待过一阵的两处在前，其余照先后；第 20 处、第 22 处没有轮到，下一次才查
    expect(km().slice(0, 20)).toEqual([21, 1, ...Array.from({ length: 18 }, (_, n) => n + 2)]);
    expect(km().slice(20)).toEqual([20, 40]);
    const [first, again] = resultsIn(model.doStreamCalls[2]) as string[];
    expect(first).toContain('：1 公里路 约 00:00；2 公里路 约 01:00；');
    expect(first).toContain('：1 公里路 约 00:30–01:30；');
    expect(first!.split('\n').at(-1)).toContain(' 2 处');
    expect(again!.split('\n').at(-1)).toContain(' 1 处');
    expect(again).toMatch(/；用户未标记的地点 约 22:30/);
    // 回复结束就都丢掉了，不等到下一次回复
    const { id: replyId } = (await store.list()).at(-1)!;
    const where = { conversationId, replyId };
    await service.location.recall(
      where,
      { ...range, coordinates: false },
      AbortSignal.timeout(5000),
    );
    expect(asked).toHaveLength(42);
  });

  it('同时查 3 处，合计最多等 10 秒；到时、回复被中止时不再等', async () => {
    const signals: AbortSignal[] = [];
    const { speak, report, clock, model } = await setup({
      points: [],
      address: (_at, signal) => {
        signals.push(signal);
        return signals.length === 1 ? Promise.resolve({ road: '一号路' }) : new Promise(() => {});
      },
      main: [query({ from: '2026-11-30' }), say('好'), query({ from: '2026-11-30' })],
    });
    await report(...[1, 2, 3, 4, 5, 6].map((n) => seen(`30 ${n + 9}:00`, n * 1000)));
    const reply = readAll(await speak());
    // 第一处查到了，接着又查一处
    await waitUntil(() => signals.length === 4);
    clock.advance(10 * second - 1);
    await sleep(20);
    expect([signals.length, model.doStreamCalls.length]).toEqual([4, 1]);
    clock.advance(1);
    await reply;
    const [text] = resultsIn(model.doStreamCalls[1]) as string[];
    expect(text).toContain('；一号路 约 10:00；用户未标记的地点 约 11:00；');
    expect(text!.split('\n').at(-1)).toContain(' 5 处');
    expect(signals.every(({ aborted }) => aborted)).toBe(true);

    const controller = new AbortController();
    const stopped = readAll(await speak(undefined, { abortSignal: controller.signal }));
    await waitUntil(() => signals.length === 7);
    controller.abort();
    await stopped;
    expect(signals.at(-1)!.aborted).toBe(true);
  });

  it('高德查不到时问和风天气，只发两位小数；坐标不准的不写路名', async () => {
    const { service: weather, asked } = await cityService();
    const { address } = maps((km) => (km === 9 ? { city: '甲市', road: '一号路' } : undefined));
    const { round, report, model, mark, api, service, clock } = await setup({
      points: [],
      services: [weather],
      address,
      main: [query({ from: '2026-11-30' }), say('好')],
    });
    // 进入时的坐标不准，历史存下以后地点删了：只剩这个坐标
    const { id } = await mark('旧地点', north(9000));
    await report(
      seen('30 08:00', 9000, { reason: 'enter', placeId: id, accuracy: 300 }),
      seen('30 09:00', 20_000),
    );
    service.location.start();
    clock.advance(32 * day);
    await api('DELETE', `/places/${id}`);
    asked.length = 0;
    await round();
    expect(resultsIn(model.doStreamCalls.at(-1))[0]).toContain(
      '；甲市 08:00；某省 某市 某区 约 09:00；',
    );
    expect(asked).toEqual([expect.stringContaining('location=134.25,72.43')]);
  });
});

describe('什么时候给', () => {
  const given = (request: Parameters<typeof namesOf>[0]) => namesOf(request).includes(recall);

  it.each<[string, Place]>([
    ['群聊', group],
    ['别人的私聊', { platform: 'telegram', platformConversationId: '2002' }],
  ])('%s：请求和没有这个功能时逐字相同；用户自己的会话才有', async (_name, place) => {
    const plain = await setup({ place, points: [] });
    const { round, clock, service } = await lived({ place });
    const same = async () => {
      const [before, after] = [await plain.round(), await round()];
      expect({ prompt: after.prompt, tools: after.tools }).toEqual({
        prompt: before.prompt,
        tools: before.tools,
      });
    };
    await same();
    // 点都到期了，只剩长期留着的历史
    service.location.start();
    clock.advance(40 * day);
    plain.clock.advance(40 * day);
    await same();
    for (const own of [web, ownerChat]) {
      expect(given(await (await lived({ place: own })).round())).toBe(true);
    }
  });

  it('没有位置数据时没有；点都到期了、还有历史时只给这一个，说明里不提另一个工具；清空以后都没有', async () => {
    const empty = await setup({ points: [] });
    expect(given(await empty.round())).toBe(false);

    const { round, clock, service, api } = await lived();
    const about = (request: Awaited<ReturnType<typeof round>>) => {
      const found = request.tools!.find(({ name }) => name === recall);
      return found && 'description' in found ? found.description : undefined;
    };
    expect(about(await round())).toBe(historyDescription(true));
    service.location.start();
    clock.advance(40 * day);
    const late = await round();
    expect(namesOf(late).filter((name) => [...both, recall].includes(name))).toEqual([recall]);
    expect(about(late)).toBe(historyDescription(false));
    expect(about(late)).not.toContain(both[0]);
    await api('DELETE', '/points');
    expect(given(await round())).toBe(false);
  });

  it('worker 没有', async () => {
    const { round, requests } = await lived({
      main: [dispatch({ instructions: '查甲' })],
      env: { LUOLI_WORKER: 'on' },
    });
    await round();
    expect(given(requests().main[0]!)).toBe(true);
    expect(given(requests().workers[0]!)).toBe(false);
    expect(workerHas(recall)).toBe(false);
  });
});

describe('参数、次数、隐私', () => {
  it('不对的不查、不算次数；一次回复最多 3 次；下一次回复重新数', async () => {
    const bad = [
      { from: '昨天' },
      { from: '2026-02-30' },
      { from: '2026-11-30', to: '2026-11-29' },
      { from: '2026-11-30', to: '2026-12-02' },
      { from: '2026-10-31', to: '2026-12-01' },
      { from: '2026-11-28', to: '2026-12-01', coordinates: true },
    ];
    const good = [
      { from: '2026-11-01', to: '2026-12-01' },
      { from: '2026-11-29', to: '2026-12-01', coordinates: true },
      { from: '2026-12-01' },
    ];
    const { round, store } = await lived({
      main: [
        ...[...bad, ...good, good[2]!].map((input) => query(input)),
        say('好'),
        query(good[2]!),
        say('好'),
      ],
    });
    await round();
    const { badDate, reversed, future, tooLong, tooLongWithCoordinates, tooMany } = historyErrors;
    const outputs = outputsOf((await store.list()).at(-1)!);
    expect(outputs.slice(0, 6)).toEqual([
      badDate,
      badDate,
      reversed,
      future,
      tooLong,
      tooLongWithCoordinates,
    ]);
    expect(outputs.at(-1)).toBe(tooMany);
    await round();
    expect(JSON.stringify(outputsOf((await store.list()).at(-1)!))).toContain(historyQueriedText);
  });

  it('回复途中 owner 换了人：以错误结束，不说有没有记录', async () => {
    const { speak, patch, store } = await lived({
      place: ownerChat,
      main: [query({ from: '2026-11-28' })],
    });
    const reply = await speak(undefined, {
      prepare: async () => {
        await patch({ LUOLI_TELEGRAM_OWNER: '2002' });
        return undefined;
      },
    });
    await readAll(reply);
    expect(outputsOf((await store.list()).at(-1)!)).toEqual([historyErrors.refused]);
  });

  it('结果只在这一次回复里：历史里、以后的回复里只有那一句；坐标、地名不进日志', async () => {
    const { address } = maps(() => ({ road: '秘密路' }));
    const { round, store, model, service, api } = await lived({
      address,
      main: [query({ from: '2026-11-28', coordinates: true }), say('好'), say('好')],
    });
    await round();
    expect(resultsIn(model.doStreamCalls[1])[0]).toContain('秘密路（纬度 72.');
    const later = await round();
    const stored = JSON.stringify(await store.list());
    for (const seenLater of [JSON.stringify(later.prompt), stored]) {
      expect(seenLater).toContain(historyQueriedText);
      for (const text of ['秘密路', '公司', '72.', '134.']) expect(seenLater).not.toContain(text);
    }

    await api('DELETE', '/points');
    const logs = JSON.stringify(service.entries);
    expect(logs).toContain('location.history_queried');
    for (const text of ['秘密路', '公司', '72.', '134.']) expect(logs).not.toContain(text);
  });
});
