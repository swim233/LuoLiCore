import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defaultPersonaPath, defineTool } from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll, ok, onClose, onlyLoopback, serve } from '../../net/test-server.js';
import { definePlugin } from '../../plugin-api.js';
import { parseServerConfig } from '../config.js';
import { settingsCredentials } from '../credentials.js';
import { openFeedsDb } from '../feeds-db.js';
import { checkPlugins, installPlugins, setupServiceTools } from '../plugins.js';
import { createServiceLayer } from '../services/layer.js';
import { fakeService, recording } from '../services/test-services.js';
import { testService } from '../test-kit.js';
import type { SettingItem, SettingsPatchError, SettingsResponse } from '../types.js';
import { settingDefinitions } from './definitions.js';
import { serviceLimitsFrom } from './plugin-settings.js';
import { describeServices, describeTools } from './view.js';

afterEach(closeAll);

const apiKeyInEnv = 'sk-env-key-0123456789';
const apiKeyInFile = 'sk-file-key-abcdef9876';
const botToken = '123456:ABC-def_ghi-secret';
const demoToken = 'demo-secret-token-123456';
const otherHost = 'other-host-abcdef';
/** OTHER_KEY 能由文件给出：这个路径不该出现在响应里 */
const otherKeyFile = '/srv/secret/other-key.pem';

const tool = (name: string, env?: string[]) =>
  defineTool({ name, description: name, input: z.object({}), env, execute: () => 'ok' });

/**
 * 照 main.ts 装一套：两个插件（alpha 有两个凭据、两个设置项、两个工具、一个装得上的服务 demo；beta 有一个
 * 缺凭据的服务 other，它的三个凭据一个能由文件给出、一个不是密钥），配置有环境变量也有设置文件，
 * GET /api/settings 照服务里的接法
 */
async function setup() {
  const server = await serve(ok('{"ok":true}', { 'content-type': 'application/json' }));
  const plugins = [
    definePlugin({
      name: 'alpha',
      credentials: [
        { name: 'DEMO_TOKEN', title: '示例口令', secret: true },
        { name: 'SEARCH_KEY', title: '搜索 key', secret: true },
      ],
      settings: [
        {
          name: 'ALPHA_COUNT',
          title: '结果条数',
          desc: '每次返回几条',
          kind: 'int',
          default: 5,
          min: 1,
          max: 10,
          unit: '条',
        },
        { name: 'ALPHA_FALLBACK', title: '退路', kind: 'switch', default: true },
      ],
      tools: [tool('dice'), tool('search', ['SEARCH_KEY'])],
      services: [
        fakeService({
          baseUrl: server.origin,
          env: ['DEMO_TOKEN'],
          auth: { type: 'header', header: 'X-Token', env: 'DEMO_TOKEN' },
          limits: { minIntervalSeconds: 300, maxRequestsPerDay: 100 },
        }),
      ],
    }),
    definePlugin({
      name: 'beta',
      credentials: [
        {
          name: 'OTHER_KEY',
          title: '私钥',
          secret: true,
          multiline: true,
          fileEnv: 'OTHER_KEY_FILE',
        },
        { name: 'OTHER_HOST', title: '主机名' },
        { name: 'OTHER_ID', title: '账号 ID' },
      ],
      services: [
        fakeService({
          name: 'other',
          env: ['OTHER_KEY', 'OTHER_HOST', 'OTHER_ID'],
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
    DEMO_MAX_REQUESTS_PER_DAY: '50',
    OTHER_HOST: otherHost,
    OTHER_KEY_FILE: otherKeyFile,
  };
  const checked = checkPlugins(plugins);
  if (!checked.ok) throw new Error(checked.error);
  const parsed = parseServerConfig(env, {
    systemUser: () => 'alice',
    pluginSettings: checked.settings,
    file: {
      ok: true,
      content: {
        LUOLI_NAME: '小璃',
        LUOLI_API_KEY: apiKeyInFile,
        LUOLI_MAX_STEPS: '80',
        LUOLI_TELEGRAM_CHATS: '-1003',
        ALPHA_COUNT: '7',
      },
    },
  });
  if (!parsed.ok) throw new Error(parsed.error);

  const { logger, report } = recording();
  const credentials = settingsCredentials({ settings: parsed.settings, env });
  const limits = serviceLimitsFrom(parsed.settings);
  const pluginSetup = installPlugins({ plugins, credentials, limits, logger, report });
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
    credentials,
    logger,
    report,
  });
  if (!installed.ok) throw new Error(installed.error);

  const tools = describeTools({ plugins, installed: installed.tools, skipped: installed.skipped });
  const services = describeServices({
    plugins,
    installed: layer.services,
    skipped: pluginSetup.skippedServices,
    credentials,
    limits,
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
  const send = async (path: string, method: string, values: unknown) => {
    const response = await service.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
    });
    return { status: response.status, body: (await response.json()) as SettingsPatchError };
  };
  return { service, layer, get, send };
}

const itemOf = (body: SettingsResponse, name: string): SettingItem =>
  body.items.find((item) => item.name === name)!;

/** 插件的项的名字，照表里的次序 */
const pluginItemNames = [
  'DEMO_TOKEN',
  'SEARCH_KEY',
  'ALPHA_COUNT',
  'ALPHA_FALLBACK',
  'DEMO_MAX_REQUESTS_PER_DAY',
  'DEMO_MIN_INTERVAL_MINUTES',
  'OTHER_KEY',
  'OTHER_HOST',
  'OTHER_ID',
  'OTHER_MAX_REQUESTS_PER_DAY',
  'OTHER_MIN_INTERVAL_MINUTES',
];

describe('GET /api/settings', () => {
  it('28 项照表里的次序，插件的项接在后面；值、来历、恢复以后的值、默认值、范围对；密钥只给有没有设置', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(body.items.map((item) => item.name)).toEqual([
      ...settingDefinitions.map((definition) => definition.name),
      ...pluginItemNames,
    ]);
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

  it('插件的项：分组 tools，带名称、属于谁；设置项带说明、单位，两项限制带单位（次、分钟）；密钥只给有没有设置，不是密钥的凭据给值；能由文件给出的凭据带 file', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(itemOf(body, 'DEMO_TOKEN')).toEqual({
      name: 'DEMO_TOKEN',
      group: 'tools',
      kind: 'secret',
      source: 'env',
      required: false,
      set: true,
      title: '示例口令',
      owner: { plugin: 'alpha', service: 'demo', role: 'credential' },
    });
    // 只给工具用的凭据不带服务
    expect(itemOf(body, 'SEARCH_KEY')).toMatchObject({
      kind: 'secret',
      source: 'default',
      set: false,
      owner: { plugin: 'alpha', role: 'credential' },
    });
    expect(itemOf(body, 'SEARCH_KEY').owner).not.toHaveProperty('service');
    expect(itemOf(body, 'ALPHA_COUNT')).toEqual({
      name: 'ALPHA_COUNT',
      group: 'tools',
      kind: 'int',
      source: 'file',
      required: false,
      value: 7,
      default: 5,
      min: 1,
      max: 10,
      fallback: { source: 'default', value: 5 },
      title: '结果条数',
      desc: '每次返回几条',
      unit: '条',
      owner: { plugin: 'alpha', role: 'setting' },
    });
    expect(itemOf(body, 'ALPHA_FALLBACK')).toEqual({
      name: 'ALPHA_FALLBACK',
      group: 'tools',
      kind: 'switch',
      source: 'default',
      required: false,
      value: true,
      default: true,
      title: '退路',
      owner: { plugin: 'alpha', role: 'setting' },
    });
    expect(itemOf(body, 'DEMO_MAX_REQUESTS_PER_DAY')).toEqual({
      name: 'DEMO_MAX_REQUESTS_PER_DAY',
      group: 'tools',
      kind: 'int',
      source: 'env',
      required: false,
      value: 50,
      default: 100,
      min: 1,
      max: 1_000_000,
      title: '每日请求上限',
      unit: '次',
      owner: { plugin: 'alpha', service: 'demo', role: 'max-requests' },
    });
    expect(itemOf(body, 'DEMO_MIN_INTERVAL_MINUTES')).toEqual({
      name: 'DEMO_MIN_INTERVAL_MINUTES',
      group: 'tools',
      kind: 'int',
      source: 'default',
      required: false,
      value: 5,
      default: 5,
      min: 1,
      max: 10_080,
      title: '监听最短间隔',
      unit: '分钟',
      owner: { plugin: 'alpha', service: 'demo', role: 'min-interval' },
    });
    expect(itemOf(body, 'OTHER_KEY')).toEqual({
      name: 'OTHER_KEY',
      group: 'tools',
      kind: 'secret',
      source: 'default',
      required: false,
      set: false,
      title: '私钥',
      owner: { plugin: 'beta', service: 'other', role: 'credential' },
      multiline: true,
      file: { env: 'OTHER_KEY_FILE', set: true },
    });
    expect(itemOf(body, 'OTHER_HOST')).toEqual({
      name: 'OTHER_HOST',
      group: 'tools',
      kind: 'text',
      source: 'env',
      required: false,
      value: otherHost,
      title: '主机名',
      owner: { plugin: 'beta', service: 'other', role: 'credential' },
    });
    expect(itemOf(body, 'OTHER_ID')).toEqual({
      name: 'OTHER_ID',
      group: 'tools',
      kind: 'text',
      source: 'default',
      required: false,
      title: '账号 ID',
      owner: { plugin: 'beta', service: 'other', role: 'credential' },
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
      { name: 'search', plugin: 'alpha', installed: false, missing: ['SEARCH_KEY'] },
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

  it('服务：装上的有每天的上限（设置的值）和今天的请求数（经服务层调过一次以后加一），没装上的带缺的凭据名；凭据设没设照合并以后的算，能由文件给出的、那个环境变量设了算设了', async () => {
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
        missing: ['OTHER_ID'],
        endpoints: 2,
        minIntervalSeconds: 60,
        env: [
          { name: 'OTHER_KEY', set: true },
          { name: 'OTHER_HOST', set: true },
          { name: 'OTHER_ID', set: false },
        ],
      },
    ]);

    await layer.call('demo', 'search', { q: '天气' });
    const after = (await get()).body;
    expect(after.services[0]!.requestsToday).toBe(1);
  });

  it('响应的全文里没有 API key、Bot token、标了密钥的凭据的值，也没有凭据文件的路径', async () => {
    const { get } = await setup();
    const { text } = await get();

    for (const secret of [apiKeyInEnv, apiKeyInFile, botToken, 'ABC-def', demoToken]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain(otherKeyFile);
  });

  it('访问控制照旧：Host 不对时 403', async () => {
    const { service } = await setup();
    const response = await service.app.request('/api/settings', {
      headers: { host: 'evil.example:7310' },
    });
    expect(response.status).toBe(403);
  });
});

describe('插件的项暂不可在运行中修改', () => {
  it('PATCH 送了插件的项：整个请求不存，那一项是 not-live，别的项一起不存', async () => {
    const { send, get } = await setup();

    const { status, body } = await send('/api/settings', 'PATCH', {
      LUOLI_MAX_STEPS: 90,
      ALPHA_COUNT: 3,
      OTHER_HOST: null,
    });

    expect(status).toBe(400);
    expect(body.problems).toEqual([
      { name: 'ALPHA_COUNT', code: 'not-live', text: '暂不可在运行中修改' },
      { name: 'OTHER_HOST', code: 'not-live', text: '暂不可在运行中修改' },
    ]);
    const after = (await get()).body;
    expect(itemOf(after, 'LUOLI_MAX_STEPS')).toMatchObject({ value: 80 });
    expect(itemOf(after, 'ALPHA_COUNT')).toMatchObject({ value: 7 });
  });

  it('测试连接送了插件的项：not-live，不测', async () => {
    const { send } = await setup();

    const { status, body } = await send('/api/settings/test', 'POST', { DEMO_TOKEN: 'x' });

    expect(status).toBe(400);
    expect(body.problems).toEqual([
      { name: 'DEMO_TOKEN', code: 'not-live', text: '暂不可在运行中修改' },
    ]);
  });
});
