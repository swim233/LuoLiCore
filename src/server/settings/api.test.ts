import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defaultPersonaPath, defineTool } from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll, ok, onClose, onlyLoopback, serve } from '../../net/test-server.js';
import { definePlugin } from '../../plugin-api.js';
import { parseServerConfig } from '../config.js';
import { openFeedsDb } from '../feeds-db.js';
import { installPlugins, setupServiceTools } from '../plugins.js';
import { createServiceLayer } from '../services/layer.js';
import { fakeService, recording } from '../services/test-services.js';
import { testService } from '../test-kit.js';
import type { SettingItem, SettingsResponse } from '../types.js';
import { settingDefinitions } from './definitions.js';
import { describeServices, describeTools } from './view.js';

afterEach(closeAll);

const apiKeyInEnv = 'sk-env-key-0123456789';
const apiKeyInFile = 'sk-file-key-abcdef9876';
const botToken = '123456:ABC-def_ghi-secret';
const demoToken = 'demo-secret-token-123456';
const otherHost = 'other-host-secret-abcdef';

const tool = (name: string, env?: string[]) =>
  defineTool({ name, description: name, input: z.object({}), env, execute: () => 'ok' });

/**
 * 照 main.ts 装一套：两个插件（alpha 有两个工具、一个装得上的服务 demo；beta 有一个缺环境变量的服务 other），
 * 配置有环境变量也有设置文件，GET /api/settings 照服务里的接法
 */
async function setup() {
  const server = await serve(ok('{"ok":true}', { 'content-type': 'application/json' }));
  const plugins = [
    definePlugin({
      name: 'alpha',
      tools: [tool('dice'), tool('search', ['LUOLI_TEST_SEARCH_KEY'])],
      services: [
        fakeService({
          baseUrl: server.origin,
          env: ['DEMO_TOKEN'],
          auth: { type: 'header', header: 'X-Token', env: 'DEMO_TOKEN' },
          limits: {
            minIntervalSeconds: 300,
            maxRequestsPerDay: 100,
            maxRequestsPerDayEnv: 'DEMO_MAX',
          },
        }),
      ],
    }),
    definePlugin({
      name: 'beta',
      services: [
        fakeService({
          name: 'other',
          env: ['OTHER_KEY', 'OTHER_HOST'],
          baseUrl: (values) => `https://${values.OTHER_HOST}`,
        }),
      ],
    }),
  ];
  const env = {
    LUOLI_BASE_URL: 'https://api.example.com/v1',
    LUOLI_MODEL: 'some-model',
    LUOLI_API_KEY: apiKeyInEnv,
    LUOLI_TELEGRAM_TOKEN: botToken,
    LUOLI_MAX_STEPS: '30',
    LUOLI_TELEGRAM_CHATS: '-1001,-1002',
    LUOLI_DB: '/srv/luoli/luoli.db',
    DEMO_TOKEN: demoToken,
    DEMO_MAX: '50',
    OTHER_HOST: otherHost,
  };
  const parsed = parseServerConfig(env, {
    systemUser: () => 'alice',
    file: {
      ok: true,
      content: {
        LUOLI_NAME: '小璃',
        LUOLI_API_KEY: apiKeyInFile,
        LUOLI_MAX_STEPS: '80',
        LUOLI_TELEGRAM_CHATS: '-1003',
      },
    },
  });
  if (!parsed.ok) throw new Error(parsed.error);

  const { logger, report } = recording();
  const pluginSetup = installPlugins({ plugins, env, logger, report });
  if (!pluginSetup.ok) throw new Error(pluginSetup.error);
  const feeds = openFeedsDb(':memory:');
  const requester = createRequester({ isBlocked: onlyLoopback });
  onClose(async () => {
    await requester.close();
    feeds.close();
  });
  const layer = createServiceLayer({ services: pluginSetup.services, feeds, requester, logger });
  const installed = setupServiceTools({
    tools: pluginSetup.tools,
    services: layer,
    tasks: () => {
      throw new Error('装配时不该取任务服务');
    },
    memories: () => {
      throw new Error('装配时不该取记忆的服务');
    },
    env,
    logger,
    report,
  });
  if (!installed.ok) throw new Error(installed.error);

  const tools = describeTools({ plugins, installed: installed.tools, skipped: installed.skipped });
  const services = describeServices({
    plugins,
    installed: layer.services,
    skipped: pluginSetup.skippedServices,
    env,
  });
  const service = await testService({
    settings: {
      current: parsed.settings,
      startup: parsed.startup,
      tools,
      services,
      requestsToday: (name) => layer.requestsToday(name),
    },
  });
  const get = async () => {
    const response = await service.request('/api/settings');
    expect(response.status).toBe(200);
    const text = await response.text();
    return { text, body: JSON.parse(text) as SettingsResponse };
  };
  return { service, layer, get };
}

const itemOf = (body: SettingsResponse, name: string): SettingItem =>
  body.items.find((item) => item.name === name)!;

describe('GET /api/settings', () => {
  it('28 项照表里的次序；值、来历、恢复以后的值、默认值、范围对；密钥只给有没有设置', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(body.items.map((item) => item.name)).toEqual(
      settingDefinitions.map((definition) => definition.name),
    );
    expect(itemOf(body, 'LUOLI_NAME')).toEqual({
      name: 'LUOLI_NAME',
      group: 'general',
      kind: 'text',
      source: 'file',
      required: false,
      value: '小璃',
      default: '洛璃',
      fallback: { source: 'default', value: '洛璃' },
    });
    expect(itemOf(body, 'LUOLI_WEB_NAME')).toEqual({
      name: 'LUOLI_WEB_NAME',
      group: 'general',
      kind: 'text',
      source: 'default',
      required: false,
      value: 'alice',
      default: 'alice',
    });
    expect(itemOf(body, 'LUOLI_REQUEST_LOG_DAYS')).toEqual({
      name: 'LUOLI_REQUEST_LOG_DAYS',
      group: 'general',
      kind: 'int',
      source: 'default',
      required: false,
      value: 30,
      default: 30,
      min: 0,
      max: 36500,
    });
    expect(itemOf(body, 'LUOLI_BASE_URL')).toEqual({
      name: 'LUOLI_BASE_URL',
      group: 'model',
      kind: 'url',
      source: 'env',
      required: true,
      value: 'https://api.example.com/v1',
    });
    expect(itemOf(body, 'LUOLI_API_KEY')).toEqual({
      name: 'LUOLI_API_KEY',
      group: 'model',
      kind: 'secret',
      source: 'file',
      required: false,
      set: true,
      fallback: { source: 'env', set: true },
    });
    expect(itemOf(body, 'LUOLI_MAX_STEPS')).toEqual({
      name: 'LUOLI_MAX_STEPS',
      group: 'reply',
      kind: 'int',
      source: 'file',
      required: false,
      value: 80,
      default: 50,
      min: 2,
      fallback: { source: 'env', value: 30 },
    });
    expect(itemOf(body, 'LUOLI_REPLY_TIMEOUT')).toMatchObject({
      source: 'default',
      value: 600,
      default: 600,
      min: 1,
      max: 2147483,
    });
    expect(itemOf(body, 'LUOLI_TELEGRAM_CHATS')).toEqual({
      name: 'LUOLI_TELEGRAM_CHATS',
      group: 'telegram',
      kind: 'ids',
      source: 'file',
      required: false,
      value: ['-1003'],
      default: [],
      fallback: { source: 'env', value: ['-1001', '-1002'] },
      // 没有会话的 id 不列名称
      names: {},
    });
    expect(itemOf(body, 'LUOLI_WAKE_WORDS')).toMatchObject({
      kind: 'words',
      source: 'default',
      value: ['nori'],
      default: ['nori'],
    });
    expect(itemOf(body, 'LUOLI_TELEGRAM_RICH')).toEqual({
      name: 'LUOLI_TELEGRAM_RICH',
      group: 'telegram',
      kind: 'switch',
      source: 'default',
      required: false,
      value: true,
      default: true,
    });
    expect(itemOf(body, 'LUOLI_TELEGRAM_WAIT_SECONDS')).toMatchObject({
      value: 2,
      default: 2,
      min: 1,
      max: 60,
    });
  });

  it('启动项：路径是绝对路径，Bot token 只给有没有设置', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(body.startup).toEqual([
      { name: 'LUOLI_WEB_PORT', value: '127.0.0.1:7310' },
      { name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: true },
      { name: 'LUOLI_TELEGRAM_API_URL', value: 'https://api.telegram.org' },
      { name: 'LUOLI_PROMPT', value: defaultPersonaPath },
      { name: 'LUOLI_DB', value: '/srv/luoli/luoli.db' },
      { name: 'LUOLI_FILES_DIR', value: '/srv/luoli/files' },
      { name: 'LUOLI_REQUESTS_DB', value: '/srv/luoli/requests.db' },
      { name: 'LUOLI_WEB_DB', value: '/srv/luoli/web.db' },
      { name: 'LUOLI_FEEDS_DB', value: '/srv/luoli/feeds.db' },
      { name: 'LUOLI_SETTINGS_FILE', value: '/srv/luoli/settings.json' },
    ]);
  });

  it('工具：插件的（没装上的带缺的变量名）在前，照发给模型的次序；核心服务自己的没有插件', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(body.tools).toEqual([
      { name: 'dice', plugin: 'alpha', installed: true },
      { name: 'search', plugin: 'alpha', installed: false, missing: ['LUOLI_TEST_SEARCH_KEY'] },
      ...[
        'read_docs',
        'call_service',
        'create_task',
        'list_tasks',
        'cancel_task',
        'update_task',
        'try_monitor',
        'read_feed',
        'add_memory',
        'update_memory',
        'delete_memory',
      ].map((name) => ({ name, installed: true })),
    ]);
  });

  it('服务：装上的有每天的上限和今天的请求数（经服务层调过一次以后加一），没装上的带缺的变量名', async () => {
    const { get, layer } = await setup();
    const before = (await get()).body;

    expect(before.services).toEqual([
      {
        name: 'demo',
        title: '示例服务',
        summary: '测试用的假服务',
        plugin: 'alpha',
        installed: true,
        endpoints: 2,
        minIntervalSeconds: 300,
        env: [{ name: 'DEMO_TOKEN', set: true }],
        maxRequestsPerDay: 50,
        requestsToday: 0,
      },
      {
        name: 'other',
        title: '示例服务',
        summary: '测试用的假服务',
        plugin: 'beta',
        installed: false,
        missing: ['OTHER_KEY'],
        endpoints: 2,
        minIntervalSeconds: 60,
        env: [
          { name: 'OTHER_KEY', set: false },
          { name: 'OTHER_HOST', set: true },
        ],
      },
    ]);

    await layer.call('demo', 'search', { q: '天气' });
    const after = (await get()).body;
    expect(after.services[0]!.requestsToday).toBe(1);
  });

  it('响应的全文里没有 API key、Bot token、服务凭据的值', async () => {
    const { get } = await setup();
    const { text } = await get();

    for (const secret of [apiKeyInEnv, apiKeyInFile, botToken, 'ABC-def', demoToken, otherHost]) {
      expect(text).not.toContain(secret);
    }
  });

  it('访问控制照旧：Host 不对时 403', async () => {
    const { service } = await setup();
    const response = await service.app.request('/api/settings', {
      headers: { host: 'evil.example:7310' },
    });
    expect(response.status).toBe(403);
  });
});
