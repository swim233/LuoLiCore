import { expect } from 'vitest';
import type { ReplyOptions, Trigger } from '../../core/index.js';
import { serve } from '../../net/test-server.js';
import { fakeService } from '../services/test-services.js';
import { fakeClock, openPanel, readAll, testStorage, waitUntil } from '../test-kit.js';
import type { LiveTask, LocationPlace, LocationPoint } from '../types.js';
import { onCleanup, scripted, setup as setupService } from '../worker/test-workers.js';

// 位置的测试共用的：经真的服务装配（testService，接法同 main.ts）、mock 模型、假时钟，和风天气是本地的假服务。坐标、地名都是编的

export const t0 = '2026-12-01T02:00:00.000Z';
export const second = 1000;
export const minute = 60 * second;
export const hour = 60 * minute;
export const day = 24 * hour;
export const at = (ms: number) => new Date(Date.parse(t0) + ms).toISOString();

export const owner = '1001';
export const author = { id: owner, name: 'Alice' };
const trigger: Trigger = { author, messageId: 'm1' };
export const locate = 'get_user_location';
export const adjust = 'set_location_interval';
export const both = [locate, adjust];
/**
 * 坐标的整数部分都大于 59：查坐标有没有漏出去时找的是「78.34」这样的一截，小的会撞上真实时间戳里的秒数
 */
export const spot = { latitude: 78.345678, longitude: 134.567891 };

let ids = 0;
export const point = (ms: number, more: Partial<LocationPoint> = {}) =>
  ({
    id: `p${++ids}`,
    at: at(ms),
    ...spot,
    accuracy: 30.4,
    reason: 'scheduled',
    ...more,
  }) as LocationPoint;

export type Place = { platform: string; platformConversationId?: string };
export const web: Place = { platform: 'web' };
export const ownerChat: Place = { platform: 'telegram', platformConversationId: owner };
export const group: Place = { platform: 'telegram', platformConversationId: '-1001' };

/** 假的城市查询：给出收到请求时的 control.place，记下收到的查询参数；那时 gate 给了的等它 */
export async function cityService(
  place: object = { country: '中国', adm1: '某省', adm2: '某市', name: '某区' },
) {
  const asked: string[] = [];
  const control: { place: object; gate?: Promise<void>; status: number; answered: number } = {
    place,
    status: 200,
    answered: 0,
  };
  const server = await serve(async (request, response) => {
    asked.push(decodeURIComponent(request.url!));
    const answer = control.place;
    await control.gate;
    response.writeHead(control.status, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ code: '200', location: [answer] }));
    control.answered++;
  });
  const service = fakeService({
    name: 'qweather',
    title: '和风天气',
    baseUrl: server.origin,
    endpoints: [
      { id: 'city_lookup', title: '城市查询', path: '/city', query: ['location', 'lang'] },
    ],
  });
  return { service, asked, control };
}

export async function setup({
  place = web,
  main = [],
  points = [point(-8 * minute)],
  env = {},
  ...options
}: {
  place?: Place;
  main?: Parameters<typeof scripted>[0]['main'];
  points?: LocationPoint[];
  env?: Record<string, string>;
} & Partial<Parameters<typeof setupService>[0]> = {}) {
  const storage = testStorage();
  const conversationId = await storage.createConversation(place);
  const model = options.model ?? scripted({ main });
  const clock = fakeClock(t0);
  const s = await setupService({
    tools: [],
    ...options,
    model,
    storage,
    conversationId,
    clock,
    env: { LUOLI_TELEGRAM_OWNER: owner, LUOLI_WORKER: 'off', ...env },
  });
  const { service } = s;
  onCleanup(() => service.location.stop());
  const api = async (method: string, path: string, body: object = {}) => {
    const response = await service.request(`/api/location${path}`, {
      method,
      ...(method === 'GET'
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    expect(response.status).toBeLessThan(300);
    return response.status === 204 ? undefined : ((await response.json()) as unknown);
  };
  const report = (...list: LocationPoint[]) => api('POST', '/points', { points: list });
  const mark = async (name: string, more: object = {}) =>
    (await api('POST', '/places', { name, ...spot, ...more })) as LocationPlace;
  if (points.length > 0) await report(...points);
  /** 连上一部能报位置的手机，返回它收到的现取的编号，照先后 */
  const phone = async () => {
    const panel = await openPanel(() => service.request('/api/events?location=1'), onCleanup);
    return () => panel.of<{ id: string }>('location-request').map(({ id }) => id);
  };
  /** 在一个会话里说一句，返回回复的流 */
  const speak = async (id = s.id, replyOptions: ReplyOptions & { tasks?: LiveTask[] } = {}) => {
    const conversation = await service.sessions!.open(id);
    await conversation.append({ author, text: '在吗', createdAt: clock.now().toISOString() });
    return conversation.reply({ triggers: [trigger], ...replyOptions });
  };
  /** 说一句、等回复完，返回这次的第一个请求 */
  const round = async (id?: string, replyOptions?: Parameters<typeof speak>[1]) => {
    const before = model.doStreamCalls.length;
    await readAll(await speak(id, replyOptions));
    return model.doStreamCalls[before]!;
  };
  /** 城市名问到了 */
  const cityKnown = () =>
    waitUntil(() => service.location.estimate(place, both)?.includes('某市') === true);
  const queried = () =>
    service.entries.filter(({ msg }) => msg === 'location.queried').map(({ fields }) => fields);
  return { ...s, clock, model, api, report, mark, phone, speak, round, cityKnown, queried };
}

export type Request = { prompt: unknown };
/** 一次请求里每条 user 消息的文字 */
export const tailOf = (request: Request | undefined) =>
  (request?.prompt as Array<{ role: string; content: unknown }>)
    .filter(({ role }) => role === 'user')
    .map(({ content }) => (content as Array<{ text?: string }>).map(({ text }) => text).join(''));

/** 一次请求里各次工具调用的结果，照模型看到的 */
export const resultsIn = (request: Request | undefined) =>
  (request?.prompt as Array<{ role: string; content: Array<{ output: { value: unknown } }> }>)
    .filter(({ role }) => role === 'tool')
    .flatMap(({ content }) => content.map(({ output }) => output.value));
