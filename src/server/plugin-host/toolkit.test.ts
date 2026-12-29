import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, silentLogger } from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll } from '../../net/test-server.js';
import { createCredentialSecrets } from '../credentials.js';
import { openFeedsDb } from '../feeds-db.js';
import { createServiceLayer } from '../services/layer.js';
import { toolSwitchDefinitions } from '../settings/plugin-settings.js';
import { createSettings, resolveSettings } from '../settings/settings.js';
import { declarePlugin } from './declaration.js';
import { createToolkit } from './toolkit.js';

// 工具箱跟着插件重建（ADR-0030）：只有正在运行的插件的工具才算（开关、分组）；呈现历史用这次运行里见过的全部工具

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  await closeAll();
});

function setup() {
  const env = { LUOLI_BASE_URL: 'http://127.0.0.1:9/v1', LUOLI_MODEL: 'test' };
  const resolved = resolveSettings({ env, systemUser: () => 'test' });
  if (!resolved.ok) throw new Error('设置有误');
  const settings = createSettings({
    path: '/nonexistent/settings.json',
    items: resolved.items,
    systemUser: () => 'test',
    env,
    write: async () => {},
  });
  const feeds = openFeedsDb(':memory:');
  const requester = createRequester();
  closing.push(
    () => requester.close(),
    () => feeds.close(),
  );
  const unused = () => {
    throw new Error('测试里不执行工具');
  };
  return createToolkit({
    settings,
    env,
    layer: createServiceLayer({ feeds, requester, logger: silentLogger }),
    secrets: createCredentialSecrets(),
    feeds,
    logger: silentLogger,
    report: () => {},
    tasks: unused,
    memories: unused,
    sendFiles: unused,
    images: unused,
    history: unused,
    workers: unused,
    location: unused,
    define: async (catalog) => {
      await settings.define(toolSwitchDefinitions(catalog.switches));
    },
  });
}

const tool = (name: string, title: string) =>
  defineTool({ name, title, description: name, input: z.object({}), execute: () => 'ok' });

describe('工具箱跟着插件重建', () => {
  it('插件卸载以后：工具和分组都没有了，呈现历史用的工具里照旧有它（显示名照旧），给的是新的数组', async () => {
    const toolkit = setup();
    const alpha = declarePlugin({
      name: 'alpha',
      title: '阿尔法',
      tools: [tool('alpha_tool', '阿')],
    });

    expect((await toolkit.rebuild([alpha], { strict: true })).ok).toBe(true);
    expect(toolkit.catalog().groups[0]).toMatchObject({ id: 'alpha', tools: ['alpha_tool'] });
    const first = toolkit.historyTools();
    expect(first.map(({ definition }) => definition.name)).toContain('alpha_tool');

    expect((await toolkit.rebuild([], { strict: false })).ok).toBe(true);
    expect(toolkit.catalog().entries.map(({ name }) => name)).not.toContain('alpha_tool');
    expect(toolkit.catalog().groups.map(({ id }) => id)).not.toContain('alpha');
    expect(
      toolkit
        .toolbox()
        .installed()
        .map(({ definition }) => definition.name),
    ).not.toContain('alpha_tool');
    expect(toolkit.historyTools().map(({ definition }) => definition.name)).toContain('alpha_tool');
    expect(toolkit.historyTools()).not.toBe(first);
    expect(toolkit.summarize.title('alpha_tool')).toBe('阿');
  });

  it('只有 worker 有的工具：认得出显示名，不列在开关和分组里；插件的工具不能和它们重名', async () => {
    const toolkit = setup();
    expect((await toolkit.rebuild([], { strict: true })).ok).toBe(true);
    const { entries, switches, groups } = toolkit.catalog();
    for (const [name, title] of [
      ['save_file', '保存文件'],
      ['save_text_file', '保存文本文件'],
    ] as const) {
      expect(toolkit.summarize.title(name)).toBe(title);
      expect([...entries, ...switches].map((entry) => entry.name)).not.toContain(name);
      expect(groups.flatMap(({ tools }) => tools)).not.toContain(name);
      const same = declarePlugin({ name: 'alpha', tools: [tool(name, '阿')] });
      expect(await toolkit.rebuild([same], { strict: false })).toMatchObject({
        ok: false,
        error: expect.stringContaining(name) as string,
      });
    }
  });
});
