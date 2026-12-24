import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import {
  createRequester,
  type Requester,
  type TextAndImages,
  type ToolQuota,
} from '@luoli/plugin-api';
import {
  caller,
  closeAll,
  onClose,
  onlyLoopback,
  serve,
  toolError,
  trialPlugin,
  type LogEntry,
} from '../../src/plugin-test-api.js';
import { addressAt } from './address.js';
import { createAmapClient } from './client.js';
import type { Point } from './coords.js';
import { createAmapParts } from './index.js';
import { createReplyCalls } from './reply-calls.js';
import * as texts from './texts.js';

// 高德地图：接口用本地的假高德，不访问外网。返回的样子和真接口核对过，内容都是编的：条款不许存它的数据

afterEach(closeAll);

const key = 'amap-key-0123456789abcdef';

/** 假高德对一个接口的回答：正文、HTTP 状态码加原文、断开连接、一直不回 */
type Reply = Record<string, unknown> | { http: number; raw: string } | 'drop' | 'hang';

const ok = (body: Record<string, unknown>) => ({
  status: '1',
  info: 'OK',
  infocode: '10000',
  ...body,
});
const refused = (infocode: number, info = 'SOME_REASON') => ({
  status: '0',
  info,
  infocode: String(infocode),
});

const regeo = (parts: Record<string, unknown>) => ok({ regeocode: { addressComponent: parts } });

const around = '/v5/place/around';
const inCity = '/v5/place/text';
const regeoPath = '/v3/geocode/regeo';
const transitPath = '/v5/direction/transit/integrated';

/** 起一个假高德，造两个工具。replies 按路径给回答，写成数组时一次用一个 */
async function fixture(replies: Record<string, Reply | Reply[]>, { paceMs = 0 } = {}) {
  const left = Object.fromEntries(
    Object.entries(replies).map(([path, reply]) => [
      path,
      Array.isArray(reply) ? [...reply] : reply,
    ]),
  );
  const requests: Array<{ path: string; params: Record<string, string> }> = [];
  const server = await serve((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) });
    const planned = left[url.pathname];
    const reply = Array.isArray(planned) ? planned.shift() : planned;
    if (reply === 'hang') return;
    if (reply === 'drop' || reply === undefined) {
      request.socket.destroy();
      return;
    }
    const raw = 'raw' in reply ? String(reply.raw) : JSON.stringify(reply);
    response.writeHead('http' in reply ? Number(reply.http) : 200, {
      'content-type': 'application/json',
    });
    response.end(raw);
  });
  const requester = createRequester({ isBlocked: onlyLoopback });
  onClose(() => requester.close());
  const options = { requester, origin: server.origin, requestMs: 300, retryMs: 20, paceMs };
  const { places, route, probe, address } = createAmapParts(options);
  const logs: LogEntry[] = [];
  type Call = ReturnType<typeof caller>;
  /** 结果拆成当次给她看的（now）和以后留下的（later） */
  const calling =
    (call: Call) =>
    async (...args: Parameters<Call>) => {
      const result = (await call(...args)) as unknown as TextAndImages;
      return { now: result.unsaved!, later: result.text, ui: result.ui };
    };
  const env = { AMAP_KEY: key };
  return {
    requests,
    logs,
    client: createAmapClient(options),
    address: ({ latitude, longitude }: Point = near) =>
      address({ latitude, longitude, signal: new AbortController().signal }, key),
    summaryOf: places.summary!,
    search: calling(caller(places, logs, { env })),
    plan: calling(caller(route, logs, { env })),
    test: (quota?: ToolQuota) =>
      Promise.resolve(
        probe({
          env,
          signal: new AbortController().signal,
          logger: { info() {}, warn() {}, error() {} },
          settings: {},
          ...(quota ? { quota } : {}),
        }),
      ),
  };
}

/** 假的计数：最多 max 次 */
function fakeQuota(max: number): ToolQuota {
  let count = 0;
  return { take: () => count < max && ++count > 0, used: () => count, limit: () => max };
}

const near = { keywords: '火锅', latitude: 35.1234, longitude: 108.4321 };
const trip = {
  origin_latitude: 35.1234,
  origin_longitude: 108.4321,
  destination_latitude: 35.2345,
  destination_longitude: 108.5432,
};

/** 高德的坐标：比填的那个点偏几百米 */
const shifted = (param: string | undefined) => {
  expect(param).toMatch(/^\d+\.\d{5},\d+\.\d{5}$/);
  const [longitude, latitude] = param!.split(',').map(Number);
  return { latitude: latitude!, longitude: longitude! };
};

const hotpot = {
  name: '甲记火锅(一号路店)',
  location: '108.43701,35.12286',
  distance: '320',
  type: '餐饮服务;火锅店;火锅店',
  pname: '丙省',
  cityname: '甲市',
  adname: '乙区',
  address: '一号路12号',
  business: {
    opentime_today: '10:00-22:00',
    tel: '000-00000000;000-11111111',
    rating: '4.6',
    cost: '85.00',
  },
};

describe('插件的声明', () => {
  it('名称、简介、凭据、两个每日上限；两个工具都要 key，只有一个带测试办法', async () => {
    const trial = await trialPlugin(new URL('.', import.meta.url));
    onTestFinished(() => trial.dispose());
    const plugin = trial.plugin()!;
    const limit = { kind: 'int', min: 1, max: 100_000, unit: '次' };

    expect(plugin).toMatchObject({
      name: 'amap',
      title: texts.pluginTitle,
      summary: texts.pluginSummary,
      credentials: [
        {
          name: 'AMAP_KEY',
          title: texts.keyMeta.title,
          desc: texts.keyMeta.description,
          secret: true,
        },
      ],
      settings: [
        {
          ...limit,
          name: 'AMAP_MAX_PLACES_PER_DAY',
          title: texts.placesLimitMeta.title,
          default: 150,
        },
        {
          ...limit,
          name: 'AMAP_MAX_ROUTES_PER_DAY',
          title: texts.routesLimitMeta.title,
          default: 300,
        },
      ],
      quotas: [
        { tool: 'search_places', setting: 'AMAP_MAX_PLACES_PER_DAY' },
        { tool: 'plan_route', setting: 'AMAP_MAX_ROUTES_PER_DAY' },
      ],
    });
    expect(plugin.tools.map(({ name, title, env }) => [name, title, env])).toEqual([
      ['search_places', texts.placesTitle, ['AMAP_KEY']],
      ['plan_route', texts.routeTitle, ['AMAP_KEY']],
    ]);
    expect(plugin.probes.map(({ tool }) => tool)).toEqual(['search_places']);
  });
});

describe('找地方', () => {
  it('给坐标时找附近的：坐标换成高德的、五位小数，没填范围时 2000 米；同时填了城市也用坐标', async () => {
    const { search, requests } = await fixture({ [around]: ok({ pois: [hotpot] }) });
    await search({ ...near, keywords: ' 火锅 ' });
    await search({ ...near, radius: 500, city: '甲市' });

    expect(requests.map(({ path }) => path)).toEqual([around, around]);
    const { location, ...params } = requests[0]!.params;
    expect(params).toEqual({
      keywords: '火锅',
      radius: '2000',
      sortrule: 'distance',
      page_size: '10',
      show_fields: 'business',
      key,
    });
    const sent = shifted(location);
    expect(sent.latitude).not.toBeCloseTo(near.latitude, 3);
    expect(sent.longitude).not.toBeCloseTo(near.longitude, 3);
    expect(requests[1]!.params).toMatchObject({ location, radius: '500' });
    expect(requests[1]!.params).not.toHaveProperty('region');

    // 范围大时按相关程度要
    await search({ ...near, radius: 5000 });
    await search({ ...near, radius: 5001 });
    expect(requests.slice(2).map(({ params }) => params.sortrule)).toEqual(['distance', 'weight']);
  });

  it('只给城市时只在这个城市里找', async () => {
    const { search, requests } = await fixture({ [inCity]: ok({ pois: [hotpot] }) });
    const { now } = await search({ keywords: '火锅', city: ' 甲市 ', radius: 500 });

    expect(requests).toEqual([
      {
        path: inCity,
        params: {
          keywords: '火锅',
          region: '甲市',
          city_limit: 'true',
          page_size: '10',
          show_fields: 'business',
          key,
        },
      },
    ]);
    expect(now.split('\n').slice(0, 2)).toEqual(['在甲市找到 1 个地点：', '1. 甲记火锅(一号路店)']);
  });

  // 省、市、区县
  it.each<[string, [string, string, string], boolean]>([
    ['甲市', ['丙省', '甲市', '乙区'], true],
    ['丙省甲市', ['丙省', '甲市', '乙区'], true],
    ['乙区', ['丙省', '甲市', '乙区'], true],
    ['戊市', ['丙省', '甲市', '乙区'], false],
    ['子丑州', ['丙省', '子丑某某族自治州', '乙县'], true],
    // 和省同名的市：不算省里别的市的
    ['子丑市', ['子丑省', '子丑市', '乙区'], true],
    ['子丑市', ['子丑省', '寅卯市', '子丑区'], false],
    ['子丑', ['子丑省', '寅卯市', '乙区'], true],
    // 直辖市、县级市也叫「市」
    ['子丑市', ['子丑市', '子丑郊县', '乙县'], true],
    ['子丑市', ['丙省', '甲市', '子丑市'], true],
  ])('高德认不出城市时会从全国各地找：填「%s」，%j 的算不算', async (city, area, counts) => {
    const [pname, cityname, adname] = area;
    const elsewhere = { ...hotpot, pname: '己省', cityname: '庚市', adname: '' };
    const { search } = await fixture({
      [inCity]: ok({ pois: [{ ...hotpot, pname, cityname, adname }, elsewhere] }),
    });
    const { now } = await search({ keywords: '火锅', city });
    expect(now.split('\n')[0]).toBe(counts ? texts.foundInCity(city, 1) : texts.noPlaces);
  });

  it('一个也没有时查一下坐标在哪个国家：国外的说明查不了，国内的、查不出来的都说没有找到', async () => {
    const { search, requests, logs } = await fixture({
      [around]: ok({ count: '0', pois: [] }),
      [regeoPath]: [
        regeo({ country: 'Somewhere', city: 'Sometown', citycode: [] }),
        regeo({ country: '中国', city: '甲市' }),
        regeo({ country: [] }),
        refused(20003),
      ],
    });
    const quota = fakeQuota(9);
    expect(await toolError(search(near, { quota }))).toBe(texts.abroad);
    expect(logs[0]!.fields).toMatchObject({ ok: false, errorType: 'abroad' });
    for (let round = 0; round < 3; round++) {
      expect((await search(near, { quota })).now).toBe(texts.noPlaces);
    }
    expect(requests).toHaveLength(8);
    expect(quota.used()).toBe(4);
  });

  it('填得不对时报错，不发请求，也不占今天的次数', async () => {
    const { search, requests } = await fixture({});
    const quota = fakeQuota(1);
    const { latitude, longitude } = near;
    for (const [input, message] of [
      [{ keywords: '火锅' }, texts.nowhere],
      [{ keywords: '火锅', city: ' ' }, texts.nowhere],
      [{ keywords: '火锅', latitude, city: '甲市' }, texts.halfPoint],
      [{ keywords: '火锅', longitude }, texts.halfPoint],
      [{ ...near, keywords: ' ' }, texts.keywordsEmpty],
      [{ ...near, keywords: '锅'.repeat(81) }, texts.keywordsTooLong(80)],
    ] as const) {
      expect(await toolError(search(input, { quota }))).toBe(message);
    }
    expect(requests).toEqual([]);
    expect(quota.used()).toBe(0);
  });

  it('结果由近到远，坐标换回她用的那一种；以后的回复里只有一句', async () => {
    const { search, summaryOf } = await fixture({
      [around]: ok({
        pois: [
          { ...hotpot, name: '远处的店', distance: '1850', business: {} },
          hotpot,
          { ...hotpot, name: '没写距离的店', distance: '' },
        ],
      }),
    });
    const { now, later, ui } = await search(near);

    const lines = now.split('\n');
    expect(lines.slice(0, 9)).toEqual([
      '在指定坐标 2000 米以内找到 3 个地点，由近到远：',
      '1. 甲记火锅(一号路店)',
      '   距离指定坐标 320 米',
      '   地址：甲市乙区一号路12号',
      '   类别：火锅店',
      '   评分：4.6（满分 5 分）',
      '   人均消费：85 元',
      '   今日营业时间：10:00-22:00',
      '   电话：000-00000000、000-11111111',
    ]);
    // 编的那一点就是坐标换成高德的以后的样子，换回来是原来的
    expect(lines[9]).toBe('   坐标：纬度 35.1234，经度 108.4321');
    expect(lines.filter((line) => /^\d/.test(line))).toEqual([
      '1. 甲记火锅(一号路店)',
      '2. 远处的店',
      '3. 没写距离的店',
    ]);
    expect(lines).toContain('   距离指定坐标 1.9 公里');
    // 存下来的只有这两样，没有高德的内容；界面上写找到几个，还没有结果、出错时只写关键词
    expect(later).toBe(texts.placesLater);
    expect(ui).toEqual({ type: 'amap-places', count: 3 });
    expect(summaryOf({ input: near, output: later, ui })).toBe('火锅 · 3 个地点');
    expect(summaryOf({ input: near })).toBe('火锅');
  });

  it.each([
    ['没有这一项', undefined],
    ['空字符串', ''],
    ['空数组', []],
  ])('没有值的项（%s）不写那一行', async (_name, empty) => {
    const bare = Object.fromEntries(Object.keys(hotpot).map((name) => [name, empty]));
    const { search } = await fixture({
      [around]: [
        ok({ pois: [{ ...bare, name: '只有名称的店' }] }),
        ok({
          pois: [
            {
              ...bare,
              name: '乙店',
              adname: '乙区',
              business: { rating: empty, cost: empty, tel: empty, opentime_today: empty },
            },
          ],
        }),
        ok({ pois: empty }),
      ],
    });
    expect((await search(near)).now.split('\n').slice(1)).toEqual(['1. 只有名称的店']);
    expect((await search(near)).now.split('\n').slice(1)).toEqual(['1. 乙店', '   地址：乙区']);
    expect((await search(near)).now).toBe(texts.noPlaces);
  });

  it('地址里已经写了市、区的不重复；直辖市的市和省同名，只写一次', async () => {
    const at = (place: Record<string, unknown>) => ({ name: '店', ...place });
    const { search } = await fixture({
      [around]: ok({
        pois: [
          at({ cityname: '甲市', adname: '乙区', address: '乙区一号路1号' }),
          at({ pname: '丁市', cityname: '丁市', adname: '丁市', address: '二号路2号' }),
        ],
      }),
    });
    const { now } = await search({ ...near, keywords: '店' });
    expect(now.split('\n').filter((line) => line.includes('地址'))).toEqual([
      '   地址：甲市乙区一号路1号',
      '   地址：丁市二号路2号',
    ]);
  });
});

const step = (road: unknown, meters: number) => ({
  instruction: '直行',
  road_name: road,
  step_distance: String(meters),
  cost: { duration: '60' },
});

describe('步行、骑行、驾车', () => {
  it('驾车：距离、用时、过路费、红绿灯和途经的路；同一条路连着的几段并成一段，没有名字的不写', async () => {
    const { plan, requests } = await fixture({
      '/v5/direction/driving': ok({
        route: {
          paths: [
            {
              distance: '18400',
              cost: { duration: '2100', tolls: '15', traffic_lights: '12' },
              steps: [
                step('甲路', 3000),
                step('', 40),
                step('甲路', 200),
                step('乙高架', 9600),
                step('', 100),
                step('丙大道', 900),
              ],
            },
            { distance: '1', steps: [] },
          ],
        },
      }),
    });
    const { now, later, ui } = await plan({ ...trip, mode: 'driving' });

    expect(now).toBe(
      [
        '驾车路线：全程 18.4 公里，预计用时 35 分钟，过路费 15 元，途经红绿灯 12 个。',
        '途经路段：甲路 3.2 公里，乙高架 9.6 公里，丙大道 900 米。',
      ].join('\n'),
    );
    expect(later).toBe(texts.routeLater);
    expect(ui).toBeUndefined();
    const { origin, destination, ...params } = requests[0]!.params;
    expect(params).toEqual({ show_fields: 'cost', key });
    expect(shifted(origin)).not.toEqual(shifted(destination));
  });

  it('途经的路太多时留最长的 8 段，照走的先后', async () => {
    const lengths = [900, 100, 800, 700, 150, 600, 500, 400, 300, 200];
    const { plan } = await fixture({
      '/v5/direction/driving': ok({
        route: {
          paths: [
            { distance: '4650', steps: lengths.map((meters, index) => step(`${index}路`, meters)) },
          ],
        },
      }),
    });
    expect((await plan({ ...trip, mode: 'driving' })).now).toBe(
      [
        '驾车路线：全程 4.7 公里。',
        '途经路段：0路 900 米，2路 800 米，3路 700 米，5路 600 米，6路 500 米，7路 400 米，8路 300 米，9路 200 米。',
      ].join('\n'),
    );
  });

  // 过路费、红绿灯是 0 时不写
  it('步行的用时在 cost 里，骑行的在外面一层，都认得', async () => {
    const steps = [step('甲路', 900)];
    const { plan } = await fixture({
      '/v5/direction/walking': ok({
        route: {
          paths: [
            {
              distance: '900',
              cost: { duration: '4500', tolls: '0', traffic_lights: '0' },
              steps,
            },
          ],
        },
      }),
      '/v5/direction/bicycling': ok({
        route: { paths: [{ distance: '900', duration: '4500', steps }] },
      }),
    });
    for (const mode of ['walking', 'bicycling'] as const) {
      expect((await plan({ ...trip, mode })).now).toBe(
        `${texts.modeNames[mode]}路线：全程 900 米，预计用时 1 小时 15 分钟。\n途经路段：甲路 900 米。`,
      );
    }
  });

  it.each([
    ['没有路线', ok({ route: { paths: [] } })],
    ['route 是空的', ok({ route: '' })],
    ['附近没有路', refused(20801)],
    ['道路不连通', refused(20802)],
  ])('%s：说没有找到，不算出错', async (_name, reply) => {
    const { plan } = await fixture({ '/v5/direction/walking': reply });
    expect((await plan({ ...trip, mode: 'walking' })).now).toBe(texts.noRoute);
  });
});

describe('公共交通', () => {
  const line = (name: string, stops: string, more = {}) => ({
    name,
    departure_stop: { name: '甲站' },
    arrival_stop: { name: '乙站' },
    via_num: stops,
    ...more,
  });
  const walking = (meters: string) => ({ distance: meters, steps: [] });
  const subway = {
    distance: '9000',
    cost: { duration: '2880', transit_fee: '4.0' },
    segments: [
      {
        walking: walking('400'),
        bus: { buslines: [line('地铁1号线(丙站--丁站)', '6'), line('另一条', '6')] },
      },
      { walking: walking('500') },
    ],
  };
  const cities = [regeo({ citycode: '001' }), regeo({ citycode: '002' })];

  it('先查两地的城市编码，再要两个方案；写明坐什么、从哪到哪、步行多远', async () => {
    const bus = {
      cost: { duration: '3700', transit_fee: '0' },
      segments: [
        {
          bus: { buslines: [line('12路', '0')] },
          railway: {
            trip: 'G0000',
            departure_stop: { name: '丙站' },
            arrival_stop: { name: '戊站' },
          },
        },
        { taxi: { distance: '3200' } },
        {},
      ],
    };
    const { plan, requests } = await fixture({
      [regeoPath]: cities,
      [transitPath]: ok({ route: { transits: [subway, bus, subway] } }),
    });
    const quota = fakeQuota(5);
    const { now } = await plan({ ...trip, mode: 'transit' }, { quota });

    expect(now).toBe(
      [
        '公共交通路线，共 2 个方案：',
        '方案 1：预计用时 48 分钟，票价 4 元，步行 900 米。',
        '步行 400 米；乘坐地铁1号线（丁站方向），从甲站到乙站，乘坐 7 站；步行 500 米。',
        '方案 2：预计用时 1 小时 2 分钟。',
        '乘坐12路，从甲站到乙站，乘坐 1 站；乘坐火车 G0000，从丙站到戊站；乘坐出租车 3.2 公里。',
      ].join('\n'),
    );
    expect(requests.map(({ path }) => path)).toEqual([regeoPath, regeoPath, transitPath]);
    const [from, to, transit] = requests.map(({ params }) => params);
    expect(transit).toEqual({
      origin: from!.location,
      destination: to!.location,
      city1: '001',
      city2: '002',
      AlternativeRoute: '2',
      show_fields: 'cost',
      key,
    });
    // 请求了三次，只算查了一次
    expect(quota.used()).toBe(1);
  });

  it('停运的提示写在那一段后面的括号里，压成一行、截短；空的、不是文字的、一个字都没有的不写', async () => {
    const ride = (tips: unknown) => ({
      bus: { buslines: [line('12路', '6', { bus_time_tips: tips })] },
    });
    const { plan } = await fixture({
      [regeoPath]: cities,
      [transitPath]: ok({
        route: {
          transits: [
            { segments: [ride('不在运营时间内，\n甲站06:06发车'), ride('')] },
            { segments: [ride(`\u202e${'长'.repeat(1000)}`), ride([])] },
          ],
        },
      }),
    });
    const leg = '乘坐12路，从甲站到乙站，乘坐 7 站';
    expect((await plan({ ...trip, mode: 'transit' })).now.split('\n').slice(1)).toEqual([
      `方案 1：${leg}（不在运营时间内， 甲站06:06发车）；${leg}。`,
      `方案 2：${leg}（${'长'.repeat(60)}）；${leg}。`,
    ]);

    const nothing = [0, 1, true, {}, '\u200b\u200d\ufeff', '（）', ' ( ) ', '（\u200b）'];
    const quiet = await fixture({
      [regeoPath]: cities,
      [transitPath]: ok({ route: { transits: [{ segments: nothing.map(ride) }] } }),
    });
    expect((await quiet.plan({ ...trip, mode: 'transit' })).now.split('\n')[1]).toBe(
      `方案 1：${nothing.map(() => leg).join('；')}。`,
    );
  });

  it('有一头在国外：说明查不了，不再查路线', async () => {
    const { plan, requests } = await fixture({
      [regeoPath]: [cities[0]!, regeo({ country: 'Somewhere', citycode: [] })],
    });
    expect(await toolError(plan({ ...trip, mode: 'transit' }))).toBe(texts.abroad);
    expect(requests).toHaveLength(2);
  });

  it('查不出城市编码、没有方案：说没有找到', async () => {
    const none = texts.noRoute;
    const unknown = await fixture({ [regeoPath]: regeo({ citycode: [] }) });
    expect((await unknown.plan({ ...trip, mode: 'transit' })).now).toBe(none);
    expect(unknown.requests).toHaveLength(2);

    const empty = await fixture({
      [regeoPath]: cities,
      [transitPath]: ok({ route: { transits: [] } }),
    });
    expect((await empty.plan({ ...trip, mode: 'transit' })).now).toBe(none);
  });
});

it('坐标明显在国外（不在国内那个矩形里）：不发请求，不占每天的和这次回复的次数', async () => {
  const { search, plan, address, requests } = await fixture({ [around]: ok({ pois: [hotpot] }) });
  const quota = fakeQuota(100);
  const away = { latitude: 48.8584, longitude: 2.2945 };
  const from = { origin_latitude: away.latitude, origin_longitude: away.longitude };
  const to = { destination_latitude: away.latitude, destination_longitude: away.longitude };
  expect(await toolError(search({ keywords: '火锅', ...away }, { quota }))).toBe(texts.abroad);
  for (const mode of ['walking', 'bicycling', 'driving', 'transit']) {
    for (const end of [from, to]) {
      expect(await toolError(plan({ ...trip, ...end, mode }, { quota }))).toBe(texts.abroad);
    }
  }
  expect(await address(away)).toBeUndefined();
  expect(requests).toEqual([]);
  expect(quota.used()).toBe(0);
  expect((await search(near)).now).toContain('甲记火锅');
});

describe('查不成', () => {
  const { badKey, accountSpent: spent, abroad } = texts;

  // 这些回答的 HTTP 状态码都是 200
  it.each([
    [10001, badKey],
    [10009, badKey],
    [10013, badKey],
    [10003, spent],
    [10044, spent],
    [40000, spent],
    [20011, abroad],
    [20800, abroad],
    [20803, texts.tooFar],
    [20003, texts.failed('UNKNOWN_ERROR')],
  ])('错误码 %i', async (infocode, message) => {
    const { plan, logs, requests } = await fixture({
      '/v5/direction/driving': refused(infocode, 'UNKNOWN_ERROR'),
    });
    expect(await toolError(plan({ ...trip, mode: 'driving' }))).toBe(message);
    expect(requests).toHaveLength(1);
    expect(logs).toEqual([
      {
        level: 'info',
        msg: 'amap.route',
        fields: expect.objectContaining({ ok: false, infocode: String(infocode) }) as unknown,
      },
    ]);
  });

  it('高德给的原因压成一行、截短；key 在截断的地方也认得出', async () => {
    const { search } = await fixture({
      [around]: refused(20003, `长\n${'长'.repeat(190)}${key}${'长'.repeat(3000)}`),
    });
    const told = await toolError(search(near));
    expect(told).toBe(texts.failed(`长 ${'长'.repeat(190)}***${'长'.repeat(5)}`));
  });

  it.each([10004, 10019, 10020, 10021])(
    '太频繁（%i）：等一会儿再试一次，仍不行才算失败；只占一次今天的次数',
    async (infocode) => {
      const busy = refused(infocode, 'TOO_FAST');
      const { search, requests } = await fixture({
        [around]: [busy, ok({ pois: [hotpot] }), busy, busy, ok({ pois: [] })],
      });
      const quota = fakeQuota(5);
      expect((await search(near, { quota })).now).toContain('找到 1 个地点');
      expect(requests).toHaveLength(2);
      expect(quota.used()).toBe(1);

      expect(await toolError(search(near))).toBe(texts.failed('TOO_FAST'));
      expect(requests).toHaveLength(4);
    },
  );

  it.each([
    ['连接断开', 'drop'],
    ['一直不回', 'hang'],
    ['回的不是 JSON', { http: 200, raw: '<html>' }],
    ['网关出错', { http: 502, raw: '' }],
    ['状态码不对，正文却说成功', { http: 500, raw: JSON.stringify(ok({ pois: [] })) }],
    ['没有错误码', { http: 200, raw: '{"status":"0"}' }],
  ] as const)('%s：都算网络错误', async (_name, reply) => {
    const { search } = await fixture({ [around]: reply });
    expect(await toolError(search(near))).toBe(texts.networkFailed);
  });

  it('同一个接口一秒里最多请求两次，多的排队，各接口各排各的；排着队时中止马上停', async () => {
    // 这里的一秒长到等不完
    const { search, address, requests } = await fixture(
      { [around]: ok({ pois: [hotpot] }), [regeoPath]: regeo({ country: '中国' }) },
      { paceMs: 60_000 },
    );
    const controller = new AbortController();
    const last = [search(near), search(near), search(near, { signal: controller.signal })].at(-1)!;
    await address();
    while (requests.length < 3) await new Promise((resolve) => setTimeout(resolve, 1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(requests.map(({ path }) => path).sort()).toEqual([regeoPath, around, around]);
    controller.abort();
    await expect(last).rejects.toThrow(/aborted/);
    expect(requests).toHaveLength(3);
  });

  it('跳转不跟着走：不把 key 带到别处', async () => {
    const other = await serve((_request, response) => response.end('{}'));
    const amap = await serve((_request, response) => {
      response.writeHead(302, { location: `${other.origin}/v5/place/around` });
      response.end();
    });
    const requester = createRequester({ isBlocked: onlyLoopback });
    onClose(() => requester.close());
    const { places } = createAmapParts({ requester, origin: amap.origin });
    await toolError(caller(places, [], { env: { AMAP_KEY: key } })(near));
    expect(other.requests).toEqual([]);
  });

  it('今天的次数用完：不发请求，写明上限', async () => {
    const { search, plan, requests, logs } = await fixture({});
    expect(await toolError(search(near, { quota: fakeQuota(0) }))).toBe(texts.placesSpent(0));
    expect(await toolError(plan({ ...trip, mode: 'walking' }, { quota: fakeQuota(0) }))).toBe(
      texts.routesSpent(0),
    );
    expect(requests).toEqual([]);
    expect(logs.map(({ fields }) => fields.errorType)).toEqual(['quota', 'quota']);
  });

  it('一次回复里两个工具合计最多 8 次，填得不对的不算；再多的不发请求，也不占今天的次数', async () => {
    const { search, plan, requests, logs } = await fixture({
      [around]: ok({ pois: [hotpot] }),
      '/v5/direction/walking': ok({ route: {} }),
    });
    const quota = fakeQuota(100);
    await toolError(search({ keywords: '火锅' }, { quota }));
    for (let count = 0; count < 4; count++) {
      await search(near, { quota });
      await plan({ ...trip, mode: 'walking' }, { quota });
    }
    const message = texts.replySpent(8);
    expect(await toolError(search(near, { quota }))).toBe(message);
    expect(await toolError(plan({ ...trip, mode: 'transit' }, { quota }))).toBe(message);
    expect(requests).toHaveLength(8);
    expect(quota.used()).toBe(8);
    expect(logs.at(-1)!.fields).toMatchObject({ ok: false, errorType: 'reply-limit' });
  });

  it('各次回复各数各的；很久没有再查的忘掉', () => {
    let now = 0;
    const calls = createReplyCalls(1, () => now);
    expect([calls.take('a'), calls.take('b'), calls.take('a')]).toEqual([true, true, false]);
    now += 60 * 60 * 1000;
    expect(calls.take('a')).toBe(false);
    now += 3 * 60 * 60 * 1000;
    expect(calls.take('a')).toBe(true);
  });

  it.each([
    ['请求途中', 'hang', 'aborted'],
    ['等着再试时', refused(10021), 'aborted'],
  ] as const)('%s被中止：马上停，不换成查询失败', async (_name, reply, errorType) => {
    const { search, requests, logs } = await fixture({ [around]: reply });
    const controller = new AbortController();
    const call = search(near, { signal: controller.signal });
    const ended = call.then(
      () => 'ok',
      (error: Error) => error.name,
    );
    while (requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    controller.abort();
    expect(await ended).not.toBe('ToolError');
    expect(requests).toHaveLength(1);
    expect(logs.at(-1)!.fields).toMatchObject({ ok: false, errorType });
  });
});

it('日志只有成没成、用时、几条、错误码；key 不在日志、报错、结果里，高德的话里带着也抹掉', async () => {
  const told: string[] = [];
  const tell = (promise: Promise<unknown>) =>
    promise.then(
      (value) => told.push(JSON.stringify(value)),
      (error: Error) => told.push(`${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`),
    );
  const { search, plan, test, logs } = await fixture({
    [around]: [ok({ pois: [hotpot] }), refused(20003, `bad ${key}`), 'drop', 'hang'],
    [inCity]: [refused(10009), refused(10001), 'drop', refused(20003, key)],
    '/v5/direction/driving': refused(10001, `INVALID ${key}`),
  });
  for (let round = 0; round < 4; round++) await tell(search(near));
  for (let round = 0; round < 4; round++) await tell(test());
  await tell(plan({ ...trip, mode: 'driving' }));

  expect(told).toHaveLength(9);
  expect(told[1]).toContain('bad ***');
  expect(told.join('\n')).not.toContain(key);
  expect(logs.map(({ msg }) => msg)).toEqual([
    ...Array<string>(4).fill('amap.places'),
    'amap.route',
  ]);
  for (const { fields } of logs) {
    expect(Object.keys(fields).filter((name) => name !== 'durationMs')).toEqual(
      fields.ok
        ? ['ok', 'results']
        : ['ok', 'errorType', ...('infocode' in fields ? ['infocode'] : [])],
    );
  }
});

describe('测试凭据', () => {
  it('真的找一次地方，成功就通，占一次今天的次数；次数用完时不发请求', async () => {
    const { test, requests } = await fixture({ [inCity]: ok({ pois: [] }) });
    const quota = fakeQuota(1);
    await test(quota);
    expect(requests.map(({ path, params }) => [path, params.key])).toEqual([[inCity, key]]);
    expect(quota.used()).toBe(1);
    expect(await toolError(test(quota))).toBe(texts.placesSpent(1));
    expect(requests).toHaveLength(1);
  });

  it.each([
    [refused(10009), texts.probeFailed.wrongType],
    [refused(10001), texts.probeFailed.badKey],
    [refused(10044, 'OVER_LIMIT'), texts.probeFailed.other('OVER_LIMIT')],
    ['hang', texts.probeFailed.timeout],
    ['drop', texts.probeFailed.network],
  ] as const)('不通时说明原因：%j', async (reply, message) => {
    const { test } = await fixture({ [inCity]: reply });
    expect(await toolError(test())).toBe(message);
  });
});

describe('坐标查地名', () => {
  const point = { latitude: 35.1234, longitude: 108.4321 };
  const options = { key, signal: new AbortController().signal };

  it('给出省市区、街道、门牌；直辖市没有市，没有的项不给', async () => {
    const { client, requests } = await fixture({
      [regeoPath]: [
        regeo({
          country: '中国',
          province: '丙省',
          city: '甲市',
          district: '乙区',
          township: '丁街道',
          citycode: '001',
          streetNumber: { street: '一号路', number: '12号' },
        }),
        regeo({
          province: '戊市',
          city: [],
          district: '己区',
          township: [],
          citycode: '002',
          streetNumber: { street: [], number: [] },
        }),
      ],
    });
    expect(await addressAt(client, point, options)).toEqual({
      country: '中国',
      province: '丙省',
      city: '甲市',
      district: '乙区',
      township: '丁街道',
      street: '一号路',
      number: '12号',
      cityCode: '001',
    });
    expect(await addressAt(client, point, options)).toEqual({
      province: '戊市',
      district: '己区',
      cityCode: '002',
    });
    const { location, ...params } = requests[0]!.params;
    expect(params).toEqual({ extensions: 'base', key });
    shifted(location);
  });

  it('给位置功能查地名：省、市、区和路名，没有门牌、街道；没有的项不给，在国外时没有', async () => {
    const at = (country: string, street: unknown) =>
      regeo({
        country,
        province: '丙省',
        city: country === '中国' ? '甲市' : [],
        district: [],
        township: '丁街道',
        streetNumber: { street, number: '12号' },
      });
    const { address } = await fixture({
      [regeoPath]: [at('中国', '一号路'), at('中国', []), at('Somewhere', 'Some Road')],
    });
    expect([await address(), await address(), await address()]).toEqual([
      { province: '丙省', city: '甲市', road: '一号路' },
      { province: '丙省', city: '甲市' },
      undefined,
    ]);
  });

  it('装上以后，填了 key 才登记给核心服务；用的是那个 key，卸载就撤掉', async () => {
    const asked: URL[] = [];
    const get = async (url: string | URL) => {
      asked.push(new URL(url));
      const body = regeo({ country: '中国', streetNumber: { street: '一号路' } });
      return { status: 200, text: async () => ({ text: JSON.stringify(body) }) };
    };
    const trial = await trialPlugin(new URL('.', import.meta.url), {
      createRequester: () => ({ get, close: async () => {} }) as unknown as Requester,
    });
    onTestFinished(() => trial.dispose());
    const ask = () => trial.host.extensions.address(point, options.signal);
    const change = async (values: Record<string, unknown>) => {
      await trial.settings.update(values);
      await trial.host.settled();
    };
    expect(await ask()).toBeUndefined();
    await change({ AMAP_KEY: key });
    expect(await ask()).toEqual({ road: '一号路' });
    expect(asked.map((url) => url.searchParams.get('key'))).toEqual([key]);
    await change({ LUOLI_PLUGIN_AMAP: false });
    expect(await ask()).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it('查不成时抛的错说得出原因', async () => {
    const { client } = await fixture({ [regeoPath]: refused(20011) });
    await expect(addressAt(client, point, options)).rejects.toMatchObject({ kind: 'abroad' });
  });
});
