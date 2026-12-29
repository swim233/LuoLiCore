import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { answer, fakeClock, readSse, scripted, testService, waitUntil } from '../test-kit.js';
import type { LocationPlace, LocationPoint, LocationResponse } from '../types.js';
import { createLocationHistory } from './history.js';
import { openLocationDb, type LocationDb } from './location-db.js';

// 位置的接口、间隔、清理（ADR-0041）：经真的服务装配（testService，接法同 main.ts）、假时钟。坐标、地名、Wi-Fi 都是编的

const t0 = '2026-12-01T00:00:00.000Z';
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
/** t0 之后（负的是之前）这么多毫秒 */
const at = (ms: number) => new Date(Date.parse(t0) + ms).toISOString();

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 临时目录里的 location.db */
function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-location-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'location.db');
}

/** 编的一处，往北 meters 米。整数部分大于 59，查有没有漏出去时不会撞上时间戳里的秒数 */
const spot = (meters = 0) => ({ latitude: 78.345678 + meters / 111_195, longitude: 134.567891 });

let ids = 0;
function point(
  ms: number,
  more: Partial<LocationPoint> & { placeId?: string; meters?: number } = {},
): LocationPoint {
  const { meters, ...rest } = more;
  return {
    id: `p${++ids}`,
    at: at(ms),
    ...spot(meters),
    accuracy: 20,
    reason: 'scheduled',
    ...rest,
  } as LocationPoint;
}

async function setup(
  options: Omit<NonNullable<Parameters<typeof testService>[0]>, 'clock'> = {},
  start: string = t0,
) {
  const clock = fakeClock(start);
  const service = await testService({ ...options, clock });
  cleanups.push(() => service.location.stop());
  const call = async <T>(method: string, path: string, body: unknown = {}) => {
    const response = await service.request(`/api/location${path}`, {
      method,
      ...(method === 'GET'
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, text, body: (text && JSON.parse(text)) as T };
  };
  const read = async () => (await call<LocationResponse>('GET', '')).body;
  const report = (...points: LocationPoint[]) => call('POST', '/points', { points });
  const mark = async (name: string, more: object = {}) =>
    (await call<LocationPlace>('POST', '/places', { name, ...spot(), ...more })).body;
  const logs = (msg: string) => service.entries.filter((e) => e.msg === msg).map((e) => e.fields);
  /** 连上实时事件，返回收到的事件名（hello 除外） */
  const listen = async () => {
    const names: string[] = [];
    const response = await service.request('/api/events');
    const reader = response.body!.getReader();
    cleanups.push(() => reader.cancel());
    readSse(reader, (block) => {
      const name = /^event: (.+)$/m.exec(block)?.[1];
      if (name) names.push(block.includes('data: {}') ? `${name} {}` : name);
    });
    await waitUntil(() => names[0] === 'hello');
    names.shift();
    return names;
  };
  return { service, clock, call, read, report, mark, logs, listen };
}

describe('上报', () => {
  it('同一批再发一遍照样算收下，只记一份；一批里先后不限，带时差的也认', async () => {
    const { report, read, logs } = await setup();
    expect(await read()).toEqual({ interval: { minutes: 60 }, places: [], last: null });

    const batch = [
      point(-10 * minute, { at: '2026-12-01T07:50:00+08:00', accuracy: 7 }),
      point(-70 * minute),
    ];
    const first = await report(...batch);
    const again = await report(...batch, point(-90 * minute));

    expect([first.status, first.body]).toEqual([200, { received: 2 }]);
    expect([again.status, again.body]).toEqual([200, { received: 3 }]);
    expect(logs('location.points')).toEqual([
      { received: 2, stored: 2 },
      { received: 3, stored: 1 },
    ]);
    expect((await read()).last).toEqual({ at: at(-10 * minute), accuracy: 7, placeId: null });
  });

  it('比现在晚 5 分钟以上的整批不收；30 天以前的收下但不存', async () => {
    const { report, read, logs } = await setup();

    const ahead = await report(point(-minute), point(5 * minute + 1));
    expect(ahead.status).toBe(400);
    expect((await read()).last).toBeNull();
    expect(logs('location.points_rejected')).toEqual([{ received: 2 }]);

    const old = await report(point(-30 * day - 1), point(-30 * day), point(5 * minute));
    expect([old.status, old.body]).toEqual([200, { received: 3 }]);
    expect(logs('location.points')).toEqual([{ received: 3, stored: 2 }]);
  });

  it('不触发回复：没有模型请求，历史里没有新消息，也不推事件', async () => {
    const model = scripted(answer('在'));
    const { service, report, mark, listen, call } = await setup({ model, taskTools: true });
    cleanups.push(() => service.sessions!.close(0, 300));
    service.tasks!.start();
    service.location.start();
    const conversationId = await service.observed.createConversation({ platform: 'web' });
    const home = await mark('家', { resident: true });
    const events = await listen();

    await report(
      point(-3 * minute, { reason: 'leave', placeId: home.id, meters: 300 }),
      point(-2 * minute, { reason: 'requested', meters: 900 }),
      point(-minute, { reason: 'enter', placeId: home.id }),
    );
    // 之后改一次地点当记号：它的事件到了，前面该到的都到了
    await call('DELETE', `/places/${home.id}`);
    await waitUntil(() => events.length > 0);

    expect(events).toEqual(['location {}']);
    expect(model.doStreamCalls).toHaveLength(0);
    const store = await service.storage.openConversation(conversationId);
    expect(await store.count()).toBe(0);
    expect((await service.storage.overviews({ textChars: 0 })).map((row) => row.id)).toEqual([
      conversationId,
    ]);
  });

  it('点留 30 天：启动时清一次，之后每天清一次', async () => {
    const { service, clock, report, read, logs } = await setup();
    await report(point(-29 * day), point(-28 * day), point(0));
    service.location.start();
    expect(logs('location.pruned')).toEqual([]);

    clock.advance(2 * day);
    expect(logs('location.pruned')).toEqual([{ count: 1 }]);
    clock.advance(day);
    expect(logs('location.pruned')).toEqual([{ count: 1 }, { count: 1 }]);
    expect((await read()).last?.at).toBe(at(0));
  });

  it('清空以后，那时和更早取得的点晚到了、重发了都不再收，照样算收下；手机的钟快几分钟时也不回来；之后的照收', async () => {
    const { service, clock, report, read, call } = await setup();
    const last = async () => (await read()).last?.at;
    const early = point(-hour);
    const ahead = point(3 * minute);
    await report(early, ahead);
    await call('DELETE', '/points');
    // 再清空一次，也不放宽
    clock.advance(minute);
    await call('DELETE', '/points');
    const again = await report(early, ahead, point(-minute), point(2 * minute));
    expect([again.status, again.body]).toEqual([200, { received: 4 }]);
    expect(await last()).toBeUndefined();
    await report(point(4 * minute));
    expect(await last()).toBe(at(4 * minute));
    // 钟不快时，算到清空的那一刻
    clock.advance(hour);
    await call('DELETE', '/points');
    await report(point(hour));
    expect(await last()).toBeUndefined();
    await report(point(hour + 2 * minute));
    expect(await last()).toBe(at(hour + 2 * minute));
    expect(service.entries.filter(({ msg }) => msg === 'location.points_cleared')).toHaveLength(3);
  });
});

describe('现在在哪个标记的地点里', () => {
  /** 只隔 120 米的两处，两边的半径盖着对方。依次收下几批点，之后在哪一处 */
  const where = (...batches: Array<LocationPoint | LocationPoint[]>) => {
    const db = openLocationDb(':memory:');
    for (const [id, meters] of [
      ['家', 0],
      ['公司', 120],
    ] as const) {
      db.addPlace({ id, name: id, ...spot(meters), radius: 150, wifi: [], resident: false });
    }
    for (const batch of batches) db.addPoints([batch].flat());
    const place = createLocationHistory(db, () => new Date(t0)).place()?.name;
    db.close();
    return place;
  };
  const enter = (placeId: string, ms: number, more: Parameters<typeof point>[1] = {}) =>
    point(ms, { meters: 60, ...more, reason: 'enter', placeId });
  const leave = (placeId: string, ms: number, more: Parameters<typeof point>[1] = {}) =>
    point(ms, { meters: 60, ...more, reason: 'leave', placeId });

  it('以进出的记录为准：坐标分不开的两处，补发的次序乱了也对；同一时刻的后记的算数', () => {
    // 坐标离家更近，但手机说进了公司
    const inWork = [enter('家', -3 * hour), leave('家', -2 * hour), enter('公司', -hour)];
    const now = point(0, { meters: 40 });
    expect(where([...inWork, now])).toBe('公司');
    expect(where(now, [...inWork].reverse())).toBe('公司');
    // 离开先到、更早的进入晚到：已经离开了，照坐标是家
    expect(where([leave('公司', -hour), now], enter('公司', -day))).toBe('家');
    // 还在外圈时又进了里面的：离开里面的，仍在外圈
    expect(where(enter('家', -hour), enter('公司', -minute), leave('公司', 0))).toBe('家');

    // 同一次定位里先进后出、先出后进；离开的那处不算以后，照坐标是另一处
    const at0 = { meters: 200 };
    expect(where([enter('公司', 0, at0), leave('公司', 0, at0)])).toBeUndefined();
    expect(where([leave('公司', 0, at0), enter('公司', 0, at0)])).toBe('公司');
    expect(where([enter('家', 0), enter('公司', 0), point(0)])).toBe('公司');
  });

  it('漏报了离开：准的点在半径外，那次进入就作废，不准的点变不回来；再进入、准的点在里面才算回来', () => {
    const home = enter('家', -hour);
    const far = point(-50 * minute, { meters: 1200 });
    const vague = point(-40 * minute, { meters: 1200, accuracy: 1200 });
    const back = point(-30 * minute, { meters: 30 });
    const vagueAgain = point(-20 * minute, { meters: 1200, accuracy: 1200 });

    // 不准的点说明不了什么：没有别的点时，进入还算数
    expect(where(home, vague)).toBe('家');
    expect(where(home, far)).toBeUndefined();
    expect(where(home, far, vague)).toBeUndefined();
    // 准的那个是后来补发的
    expect(where(home, vague, far)).toBeUndefined();
    expect(where(home, far, vague, back)).toBe('家');
    expect(where(home, far, vague, back, vagueAgain)).toBe('家');
    expect(where(home, far, vague, enter('家', -30 * minute, { accuracy: 2000 }))).toBe('家');
    // 刚报进入的那个点，坐标飘了也算
    expect(where(enter('家', 0, { meters: 900 }))).toBe('家');
  });

  it('漏报了进入、刚标记：准的点在半径以内，算在最近的那个里；正是报离开它的点不算', () => {
    expect(where(point(0, { meters: 40 }))).toBe('家');
    expect(where(point(0, { meters: 80 }))).toBe('公司');
    expect(where(point(0, { meters: 40, accuracy: 2000 }))).toBeUndefined();
    const left = leave('公司', -minute, { meters: 260 });
    expect(where(left)).toBeUndefined();
    expect(where(left, point(0, { meters: 260 }))).toBe('公司');
  });
});

describe('标记的地点', () => {
  it('增、改、删：没给的取默认，名字去掉首尾空白；改是整个换掉', async () => {
    const { call, read, mark } = await setup();
    const home = await mark('  家 ', { wifi: ['tree-5G', 'tree-5G', 'tree'], resident: true });
    expect(home).toEqual({
      id: expect.any(String) as string,
      name: '家',
      ...spot(),
      radius: 150,
      wifi: ['tree-5G', 'tree'],
      resident: true,
    });
    const work = await mark('公司', { radius: 1000 });
    expect((await read()).places).toEqual([home, work]);

    const changed = { name: '家', ...spot(10), radius: 100 };
    const put = await call('PUT', `/places/${home.id}`, changed);
    expect(put.body).toEqual({ ...changed, id: home.id, wifi: [], resident: false });
    expect((await read()).places).toEqual([put.body, work]);

    expect((await call('DELETE', `/places/${home.id}`)).status).toBe(204);
    expect((await read()).places).toEqual([work]);
    for (const method of ['PUT', 'DELETE']) {
      const gone = await call(method, `/places/${home.id}`, { ...changed, name: '别处' });
      expect([gone.status, gone.body]).toEqual([404, { code: 'missing', error: '此地点已不存在' }]);
    }
  });
});

describe('上报的间隔', () => {
  it('重启以后接着算：没到时的还在，停着的时候到了的恢复', async () => {
    const path = tempPath();
    /** 在 ms 这一刻启动一次 */
    const run = async (ms: number, during: (s: Awaited<ReturnType<typeof setup>>) => unknown) => {
      const locationDb: LocationDb = openLocationDb(path);
      const s = await setup({ locationDb }, at(ms));
      s.service.location.start();
      await during(s);
      s.service.location.stop();
      expect(s.clock.pending()).toEqual([]);
      locationDb.close();
    };
    await run(0, ({ service }) =>
      service.location.changeInterval({ minutes: 30, until: new Date(at(2 * hour)), by: 'user' }),
    );
    await run(hour, async ({ service, read, clock, listen }) => {
      expect((await read()).interval.minutes).toBe(30);
      const events = await listen();
      clock.advance(hour);
      await waitUntil(() => events.length > 0);
      expect(events).toEqual(['location {}']);
      service.location.changeInterval({ minutes: 30, until: new Date(at(3 * hour)), by: 'user' });
    });
    await run(4 * hour, async ({ read }) => {
      expect((await read()).interval).toEqual({ minutes: 60 });
    });
  });
});

describe('隐私、退出、库', () => {
  it('坐标、地点的名字、Wi-Fi 的名字不进日志，也不进报错', async () => {
    const path = tempPath();
    const locationDb = openLocationDb(path);
    const broken = new DatabaseSync(path);
    cleanups.push(() => broken.close());
    const { service, call, report, mark } = await setup({ locationDb });
    service.location.start();
    const secret = { name: '秘密基地', wifi: ['secret-wifi'] };
    const home = await mark(secret.name, secret);
    const place = { ...secret, ...spot() };
    const replies = [
      await call('POST', '/places', place),
      await call('POST', '/places', { ...place, name: '秘密基地'.repeat(9), radius: 5 }),
      await call('PUT', '/places/none', { ...place, name: '秘密基地二' }),
      await call('POST', '/places', { ...place, latitude: '78.345678', wifi: 'secret-wifi' }),
      await report(point(hour, { reason: 'enter', placeId: home.id })),
      await report(point(0, { at: '秘密基地', latitude: 978.345678 })),
    ];
    expect(replies.map((reply) => reply.status)).toEqual([409, 400, 404, 400, 400, 400]);
    await report(point(-29 * day), point(0, { reason: 'leave', placeId: home.id }));
    await call('DELETE', '/points');
    // 存 Wi-Fi 的那一格坏了
    await call('PUT', `/places/${home.id}`, place);
    broken.prepare('UPDATE places SET wifi = ?').run('[#secret-wifi"]');
    replies.push(await call('GET', ''), await call('POST', '/places', place));
    // 库关了：接口 500，定时清理记一行
    locationDb.close();
    replies.push(await report(point(0)), await call('POST', '/places', place));
    expect(replies.slice(-4).map((reply) => reply.status)).toEqual(Array(4).fill(500));
    service.location.start();

    const written = JSON.stringify([service.entries, replies.map((reply) => reply.text)]);
    expect(written).toContain('location.prune_failed');
    for (const word of ['秘密', 'secret', '78.345', '134.567']) expect(written).not.toContain(word);
  });

  it('过期、清空的点，删掉、改掉的地点，在库文件的原始字节里也找不到（库还开着）；有人占着读时不等，下一次再抹', async () => {
    const path = tempPath();
    const locationDb = openLocationDb(path);
    cleanups.push(() => locationDb.close());
    const { service, clock, call, report, mark } = await setup({ locationDb });
    const inFiles = (id: string) =>
      readdirSync(dirname(path)).some((file) =>
        readFileSync(join(dirname(path), file)).includes(id),
      );
    await report(point(-29 * day, { id: 'old-point' }), point(0, { id: 'new-point' }));
    expect([inFiles('old-point'), inFiles('new-point')]).toEqual([true, true]);

    clock.advance(2 * day);
    service.location.start();
    expect([inFiles('old-point'), inFiles('new-point')]).toEqual([false, true]);
    await call('DELETE', '/points');
    expect(inFiles('new-point')).toBe(false);

    const home = await mark('first-name', { wifi: ['first-wifi'] });
    await call('PUT', `/places/${home.id}`, { name: 'second-name', ...spot() });
    expect(['first-name', 'first-wifi', 'second-name'].map(inFiles)).toEqual([false, false, true]);
    await call('DELETE', `/places/${home.id}`);
    expect(inFiles('second-name')).toBe(false);

    // 另一个连接占着读（像备份那样）
    await report(point(2 * day + 1000, { id: 'last-point' }));
    const reader = new DatabaseSync(path, { readOnly: true });
    cleanups.push(() => reader.isOpen && reader.close());
    reader.exec('BEGIN');
    reader.prepare('SELECT * FROM points').all();
    const started = performance.now();
    expect((await call('DELETE', '/points')).status).toBe(204);
    expect(performance.now() - started).toBeLessThan(2000);
    expect([...locationDb.points()]).toEqual([]);
    expect(inFiles('last-point')).toBe(true);
    reader.exec('COMMIT');
    // 每天的清理没有可删的，也收拢一遍
    clock.advance(day);
    expect(inFiles('last-point')).toBe(false);
  });

  it('文件的版本比程序新时打不开', () => {
    const path = tempPath();
    openLocationDb(path).close();
    const raw = new DatabaseSync(path);
    raw.exec('PRAGMA user_version = 99');
    raw.close();
    expect(() => openLocationDb(path)).toThrow('location.db 的版本比程序新');
  });
});
