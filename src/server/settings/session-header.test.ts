import { afterEach, describe, expect, it } from 'vitest';
import { closeAll } from '../../net/test-server.js';
import { answer, httpEndpoint, modelService, type EndpointCall } from './test-model.js';

// 会话请求头（LUOLI_SESSION_HEADER）：开着时连模型的请求带 X-Session-Id，值是 session id（一段一个）；运行中改了下一次
// 调用生效；附加请求头里写了同名的一行时开着以开关为准、关着照发那一行。模型服务端是真的本地 HTTP 服务（httpEndpoint），
// 看的是它收到的请求头

const teamA = 'team-7f3a91c2e5d4';
const own = 'own-session-0a1b2c3d';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

async function setup(env: Record<string, string>) {
  const server = await httpEndpoint((call) => answer(call, '好'));
  const t = await modelService({
    env: { LUOLI_BASE_URL: server.baseURL, ...env },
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

describe('附加请求头里写了同名的一行', () => {
  it('不分大小写：开着时只发一个，值是 session id；关着时照发那一行的值；别的附加请求头照发', async () => {
    for (const name of ['X-Session-Id', 'x-session-id', 'X-SESSION-ID', 'x-Session-ID']) {
      const { patchSource, send, calls, sessionIdOf } = await setup({
        LUOLI_MODEL_HEADERS: `X-Demo-Team: ${teamA}\n${name}: ${own}`,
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
