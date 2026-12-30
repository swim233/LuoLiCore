import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { closeAll } from '../net/test-server.js';
import { tempDir } from './services/test-services.js';
import { testConfig, testPluginDeps, testPlugins, testService } from './test-kit.js';
import type { SettingsResponse } from './types.js';
import { repoPlugins } from './test-plugins.js';

// 仓库里的插件经宿主安装以后整理成的声明（ADR-0030）
const plugins = await repoPlugins();

// 高德地图的设置项（ADR-0023），用真的插件清单走一遍：不调用工具，不访问外网（请求器只放行本机）

afterEach(closeAll);

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** 总是回答「好」 */
function replying() {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: '好' },
          { type: 'text-end', id: 't' },
          { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
        ],
      }),
    }),
  });
}

async function setup() {
  const prepared = testPlugins(plugins);
  // worker 的开关关着：能分派时她的工具另换过一遍（见 worker/arrange.test.ts）
  const config = testConfig({
    dir: tempDir(),
    env: { LUOLI_WORKER: 'off' },
    pluginSettings: prepared.settings,
  });
  const { feeds, requester } = testPluginDeps();
  const model = replying();
  const service = await testService({
    model,
    settings: { current: config.settings, startup: config.startup },
    plugins: { prepared, env: config.env, feeds, requester },
  });
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => service.tasks!.stop());
  const patch = async (values: Record<string, unknown>) => {
    const response = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
    });
    expect(response.status).toBe(200);
  };
  const get = async () =>
    (await (await service.request('/api/settings')).json()) as SettingsResponse;
  const chat = async (text: string, conversationId?: string) => {
    const response = await service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, ...(conversationId ? { conversationId } : {}) }),
    });
    expect(response.status).toBe(200);
    await response.text();
    return response.headers.get('x-conversation-id')!;
  };
  const namesOf = (index: number) =>
    (model.doStreamCalls[index]?.tools ?? []).map((tool) => tool.name);
  return { model, patch, get, chat, namesOf };
}

describe('高德地图（真的 amap 插件）', () => {
  const amapKey = 'amap-key-0123456789abcdef';

  it('填上 key 才有两个工具；关掉查找地点以后，查询路线的说明不再提它，设置里给的和发出去的相同；接口里没有 key', async () => {
    const { chat, namesOf, patch, model, get } = await setup();
    const id = await chat('一');
    expect(namesOf(0)).not.toContain('plan_route');

    await patch({ AMAP_KEY: amapKey });
    await chat('二', id);
    expect(namesOf(1).slice(0, 3)).toEqual(['search_places', 'plan_route', 'fetch']);
    await patch({ LUOLI_TOOL_SEARCH_PLACES: false });
    const without = await get();
    await chat('三', id);
    await patch({ LUOLI_TOOL_SEARCH_PLACES: null });
    const restored = await get();

    const sent = [1, 2].map((index) => {
      const tool = model.doStreamCalls[index]!.tools!.find(({ name }) => name === 'plan_route');
      return tool?.type === 'function' ? tool.description : undefined;
    });
    const mention = '；仅知道地点的名称时，先使用 search_places 查找该地点的坐标';
    expect(sent[0]).toContain(mention);
    expect(sent[1]).toBe(sent[0]!.replace(mention, ''));
    const listed = ({ tools }: SettingsResponse) =>
      tools.find(({ name }) => name === 'plan_route')!.description;
    expect([listed(restored), listed(without)]).toEqual(sent);

    expect(restored.items.find(({ name }) => name === 'AMAP_KEY')).toMatchObject({
      kind: 'secret',
      set: true,
      desc: '在高德开放平台创建，服务平台须选择「Web 服务」，无需开启数字签名。',
    });
    expect(JSON.stringify([without, restored])).not.toContain(amapKey);
  });
});
