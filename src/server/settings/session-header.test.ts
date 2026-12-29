import { afterEach, describe, expect, it } from 'vitest';
import { closeAll } from '../../net/test-server.js';
import { answer, httpEndpoint, modelService, type EndpointCall, type Route } from './test-model.js';

// 会话请求头（LUOLI_SESSION_HEADER）：开着时连模型的请求带 X-Session-Id，值是 session id（一段一个）；运行中改了下一次
// 调用生效；附加请求头里写了同名的一行时开着以开关为准、关着照发那一行。模型服务端是真的本地 HTTP 服务（httpEndpoint），
// 看的是它收到的请求头

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const teamA = 'team-7f3a91c2e5d4';
const own = 'own-session-0a1b2c3d';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

async function setup(
  route: Route = (call) => answer(call, '好'),
  options: Omit<Parameters<typeof modelService>[0], 'routes' | 'endpoint'> = {},
) {
  const server = await httpEndpoint(route);
  const t = await modelService({
    ...options,
    env: { LUOLI_BASE_URL: server.baseURL, ...options.env },
    routes: {},
    endpoint: globalThis.fetch,
  });
  cleanups.push(t.cleanup);
  /** 这个会话此刻的当前段的 session id */
  const sessionIdOf = async (conversationId: string) =>
    (await (await t.service.storage.openConversation(conversationId)).currentSegment()).sessionId;
  return { ...t, calls: server.calls, sessionIdOf };
}

/** 服务端收到的 X-Session-Id（同名的几个会被合成「值1, 值2」）；没有时 null */
const sent = (call: EndpointCall) => call.headers.get('x-session-id');

describe('开关', () => {
  it('默认开；回复带当前段的 session id，同一段里不变，手动压缩以后换新的（整理记忆、摘要带被总结的那一段的）', async () => {
    const { source, send, calls, service, sessionIdOf, logs } = await setup(undefined, {
      memoryTools: true,
    });
    expect(await source()).toMatchObject({ sessionHeader: true });

    const { conversationId } = await send('一');
    const first = await sessionIdOf(conversationId);
    expect(first).toMatch(uuidV4);
    await send('二', conversationId);
    const conversation = await service.sessions!.open(conversationId);
    expect((await conversation.compact({ by: { id: 'u-alice', name: 'Alice' } })).result).toBe(
      'compacted',
    );
    const second = await sessionIdOf(conversationId);
    expect(second).not.toBe(first);
    await send('三', conversationId);

    // 两次回复、整理记忆、摘要、压缩以后的回复
    expect(logs('memory_curate.end')).toHaveLength(1);
    expect(calls.map(sent)).toEqual([first, first, first, first, second]);
    expect(logs('reply.end').map((entry) => entry.fields.sessionId)).toEqual([
      first,
      first,
      second,
    ]);
    expect(logs('summary.end')[0]?.fields).toMatchObject({ sessionId: first });
  });
});

describe('附加请求头里写了同名的一行', () => {
  it('不分大小写：开着时只发一个，值是 session id；关着时照发那一行的值；别的附加请求头照发', async () => {
    for (const name of ['X-Session-Id', 'x-session-id', 'X-SESSION-ID', 'x-Session-ID']) {
      const { patchSource, send, calls, sessionIdOf } = await setup(undefined, {
        env: { LUOLI_MODEL_HEADERS: `X-Demo-Team: ${teamA}\n${name}: ${own}` },
      });
      const { conversationId } = await send('一');
      const id = await sessionIdOf(conversationId);
      expect((await patchSource({ sessionHeader: false })).status).toBe(200);
      await send('二', conversationId);
      expect((await patchSource({ sessionHeader: true })).status).toBe(200);
      await send('三', conversationId);

      expect(calls.map(sent), name).toEqual([id, own, id]);
      expect(
        calls.map((call) => call.headers.get('x-demo-team')),
        name,
      ).toEqual([teamA, teamA, teamA]);
      await cleanups.pop()!();
    }
  });
});
