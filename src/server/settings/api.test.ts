import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defaultPersonaPath, defineTool } from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll, ok, onClose, onlyLoopback, serve } from '../../net/test-server.js';
import { declarePlugin } from '../plugin-host/declaration.js';
import { parseServerConfig } from '../config.js';
import { openFeedsDb } from '../feeds-db.js';
import { fakeService, tempDir } from '../services/test-services.js';
import { testPlugins, testService } from '../test-kit.js';
import type { PluginStatuses } from '../plugin-host/declaration.js';
import type {
  SettingItem,
  SettingsEvent,
  SettingsPatchError,
  SettingsPatchResponse,
  SettingsResponse,
} from '../types.js';
import { settingDefinitions } from './definitions.js';
import { readSettingsFile } from './file.js';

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
async function setup({
  statuses,
  file,
}: {
  statuses?: PluginStatuses;
  /** 设置文件的内容；不给时是下面那一份 */
  file?: Record<string, unknown>;
} = {}) {
  const server = await serve(ok('{"ok":true}', { 'content-type': 'application/json' }));
  const plugins = [
    declarePlugin({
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
          step: 2,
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
    declarePlugin({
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
  // 设置文件在临时目录里（改设置的接口要写它）
  const settingsPath = join(tempDir(), 'settings.json');
  writeFileSync(
    settingsPath,
    JSON.stringify(
      file ?? {
        LUOLI_NAME: '小璃',
        LUOLI_API_KEY: apiKeyInFile,
        LUOLI_MAX_STEPS: '80',
        LUOLI_TELEGRAM_CHATS: '-1003',
        ALPHA_COUNT: '7',
      },
    ),
  );
  const env = {
    LUOLI_BASE_URL: 'https://api.example.com/v1',
    LUOLI_MODEL: 'some-model',
    LUOLI_API_KEY: apiKeyInEnv,
    LUOLI_TELEGRAM_TOKEN: botToken,
    LUOLI_MAX_STEPS: '30',
    LUOLI_TELEGRAM_CHATS: '-1001,-1002',
    LUOLI_DB: '/srv/luoli/luoli.db',
    LUOLI_SETTINGS_FILE: settingsPath,
    DEMO_TOKEN: demoToken,
    DEMO_MAX_REQUESTS_PER_DAY: '50',
    OTHER_HOST: otherHost,
    OTHER_KEY_FILE: otherKeyFile,
  };
  const prepared = testPlugins(plugins);
  const parsed = parseServerConfig(env, {
    systemUser: () => 'alice',
    pluginSettings: prepared.settings,
    file: readSettingsFile(settingsPath),
  });
  if (!parsed.ok) throw new Error(parsed.error);

  const feeds = openFeedsDb(':memory:');
  const requester = createRequester({ isBlocked: onlyLoopback });
  onClose(async () => {
    await requester.close();
    feeds.close();
  });
  const service = await testService({
    settings: {
      current: parsed.settings,
      startup: parsed.startup,
      ...(statuses ? { statuses } : {}),
    },
    plugins: { prepared, env, feeds, requester },
  });
  const layer = service.layer!;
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
  return { service, layer, get, send, settingsPath };
}

const itemOf = (body: SettingsResponse, name: string): SettingItem =>
  body.items.find((item) => item.name === name)!;

/** 核心服务自己的工具和显示名，照发给模型的次序（装上了服务时） */
const coreToolTitles = [
  ['read_docs', '读取文档'],
  ['call_service', '调用服务'],
  ['create_task', '创建任务'],
  ['list_tasks', '列出任务'],
  ['cancel_task', '取消任务'],
  ['update_task', '修改任务'],
  ['try_monitor', '测试监听'],
  ['read_feed', '查看动态'],
  ['add_memory', '新增记忆'],
  ['update_memory', '更新记忆'],
  ['delete_memory', '删除记忆'],
  ['search_history', '检索历史消息'],
  ['read_history', '读取历史消息'],
  ['send_file', '发送文件'],
  ['send_text_file', '发送文本文件'],
  ['get_original_image', '查看原图'],
  ['run_worker', '分派 worker'],
  ['stop_worker', '中止 worker'],
] as const;

/** 插件的项的名字，照表里的次序（每个工具的开关接在最后，照发给模型的次序） */
const pluginItemNames = [
  'DEMO_TOKEN',
  'SEARCH_KEY',
  'ALPHA_COUNT',
  'ALPHA_FALLBACK',
  'DEMO_ENABLED',
  'DEMO_MAX_REQUESTS_PER_DAY',
  'DEMO_MIN_INTERVAL_MINUTES',
  'OTHER_KEY',
  'OTHER_HOST',
  'OTHER_ID',
  'OTHER_ENABLED',
  'OTHER_MAX_REQUESTS_PER_DAY',
  'OTHER_MIN_INTERVAL_MINUTES',
  'LUOLI_TOOL_DICE',
  'LUOLI_TOOL_SEARCH',
  ...coreToolTitles.map(([name]) => `LUOLI_TOOL_${name.toUpperCase()}`),
];

describe('GET /api/settings', () => {
  it('43 项照表里的次序，插件的项接在后面；值、来历、恢复以后的值、默认值、范围对；密钥只给有没有设置', async () => {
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
      step: 2,
      owner: { plugin: 'alpha', role: 'setting' },
    });
    // 没声明步长的不带
    expect(itemOf(body, 'DEMO_MAX_REQUESTS_PER_DAY')).not.toHaveProperty('step');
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
    expect(itemOf(body, 'LUOLI_TOOL_SEARCH')).toEqual({
      name: 'LUOLI_TOOL_SEARCH',
      group: 'tools',
      kind: 'switch',
      source: 'default',
      required: false,
      value: true,
      default: true,
      title: 'search',
      owner: { role: 'tool', tool: 'search', plugin: 'alpha' },
    });
    // 核心服务自己的工具：没有插件，名称是显示名
    expect(itemOf(body, 'LUOLI_TOOL_CREATE_TASK')).toMatchObject({
      title: '创建任务',
      owner: { role: 'tool', tool: 'create_task' },
    });
    expect(itemOf(body, 'LUOLI_TOOL_CREATE_TASK').owner).not.toHaveProperty('plugin');
    expect(itemOf(body, 'DEMO_ENABLED')).toEqual({
      name: 'DEMO_ENABLED',
      group: 'tools',
      kind: 'switch',
      source: 'default',
      required: false,
      value: true,
      default: true,
      title: '启用',
      owner: { plugin: 'alpha', service: 'demo', role: 'enabled' },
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
      desc: '监听任务的间隔不可短于此值。',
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
    const { get, settingsPath } = await setup();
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
      { name: 'LUOLI_WORKERS_DB', value: '/srv/luoli/workers.db' },
      { name: 'LUOLI_SEARCH_DB', value: '/srv/luoli/search.db' },
      { name: 'LUOLI_SETTINGS_FILE', value: settingsPath },
    ]);
  });

  it('工具：全部可能出现的工具照发给模型的次序，带显示名（没有的是工具名）、插件、开关、装没装上，没装上的带缺的凭据名', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(body.tools).toEqual([
      {
        name: 'dice',
        title: 'dice',
        plugin: 'alpha',
        enabled: true,
        installed: true,
        testable: false,
        description: 'dice',
        callsToday: { total: 0, failed: 0 },
      },
      {
        name: 'search',
        title: 'search',
        plugin: 'alpha',
        enabled: true,
        installed: false,
        missing: ['SEARCH_KEY'],
        testable: false,
        description: 'search',
        callsToday: { total: 0, failed: 0 },
      },
      ...coreToolTitles.map(([name, title]) => ({
        name,
        title,
        enabled: true,
        installed: true,
        testable: false,
        description: expect.any(String) as string,
        callsToday: { total: 0, failed: 0 },
      })),
    ]);
  });

  it('工具的组：插件的组在前（没写名称时是第一个工具的显示名），然后是外部服务、任务、监听、记忆、发送文件；组里照发给模型的次序', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(body.toolGroups).toEqual([
      { id: 'alpha', title: 'dice', plugin: 'alpha', tools: ['dice', 'search'] },
      {
        id: 'services',
        title: '外部服务',
        desc: '阅读服务文档，调用已安装的服务。',
        tools: ['read_docs', 'call_service'],
        needsService: true,
      },
      {
        id: 'tasks',
        title: '任务',
        desc: '创建、查看、修改、取消定时任务与监听任务。',
        tools: ['create_task', 'list_tasks', 'cancel_task', 'update_task'],
      },
      {
        id: 'monitors',
        title: '监听',
        desc: '测试监听任务的描述，查看监听任务保存的条目。',
        tools: ['try_monitor', 'read_feed'],
        needsService: true,
      },
      {
        id: 'memory',
        title: '记忆',
        desc: '新增、更新、删除会话的记忆。',
        tools: ['add_memory', 'update_memory', 'delete_memory'],
        master: 'LUOLI_MEMORY',
      },
      {
        id: 'history',
        title: '历史消息',
        desc: '检索、读取此会话中更早的消息。',
        tools: ['search_history', 'read_history'],
        // 这里没给检索的索引（同 search.db 打不开）
        unavailable: true,
      },
      {
        id: 'files',
        title: '发送文件',
        desc: '把网上的文件或写好的文本文件发到会话中。',
        tools: ['send_file', 'send_text_file'],
      },
      {
        id: 'captions',
        title: '图像描述生成',
        desc: '开启时，图片以文字描述代替，减少每次请求上传的数据。仅触发回复的消息及其回复的消息中的图片附上原图，且仅在这次回复中；描述由回复所用的模型生成，同一张图仅生成一次。',
        tools: ['get_original_image'],
        master: 'LUOLI_IMAGE_CAPTIONS',
      },
      {
        id: 'worker',
        title: 'worker',
        tools: ['run_worker', 'stop_worker'],
        master: 'LUOLI_WORKER',
      },
    ]);
  });

  it('服务：开关、每天的上限（设置的值）和今天的请求数（经服务层调过一次以后加一，没装上的也给），没装上的带缺的凭据名；凭据设没设照合并以后的算，能由文件给出的、那个环境变量设了算设了', async () => {
    const { get, layer } = await setup();
    const before = (await get()).body;

    expect(before.services).toEqual([
      {
        name: 'demo',
        title: '示例服务',
        summary: '测试用的假服务',
        plugin: 'alpha',
        enabled: true,
        testable: false,
        installed: true,
        endpoints: 2,
        endpointList: [
          { id: 'item', title: '条目' },
          { id: 'search', title: '搜索' },
        ],
        minIntervalSeconds: 300,
        env: [{ name: 'DEMO_TOKEN', set: true }],
        maxRequestsPerDay: 50,
        requestsToday: 0,
        monitorTasks: 0,
      },
      {
        name: 'other',
        title: '示例服务',
        summary: '测试用的假服务',
        plugin: 'beta',
        enabled: true,
        testable: false,
        installed: false,
        missing: ['OTHER_ID'],
        endpoints: 2,
        endpointList: [
          { id: 'item', title: '条目' },
          { id: 'search', title: '搜索' },
        ],
        minIntervalSeconds: 60,
        env: [
          { name: 'OTHER_KEY', set: true },
          { name: 'OTHER_HOST', set: true },
          { name: 'OTHER_ID', set: false },
        ],
        maxRequestsPerDay: 100,
        requestsToday: 0,
        monitorTasks: 0,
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

  it('插件的设置项有启动钩子报的状态时带 status（ADR-0025）；PATCH 的返回、settings 事件里同样带；别的项没有', async () => {
    const { get, send, service } = await setup({
      statuses: new Map([['ALPHA_FALLBACK', 'obscura 0.2.8']]),
    });
    const broadcasts: Array<{ event: string; data: unknown }> = [];
    vi.spyOn(service.events, 'broadcast').mockImplementation((event, data) => {
      broadcasts.push({ event, data });
    });

    const { body } = await get();
    expect(itemOf(body, 'ALPHA_FALLBACK')).toMatchObject({ status: 'obscura 0.2.8' });
    expect(body.items.filter((item) => item.status !== undefined)).toHaveLength(1);

    const patched = await send('/api/settings', 'PATCH', { ALPHA_FALLBACK: false });
    expect(patched.status).toBe(200);
    const items = (patched.body as unknown as SettingsPatchResponse).items;
    expect(items.find((item) => item.name === 'ALPHA_FALLBACK')).toMatchObject({
      value: false,
      status: 'obscura 0.2.8',
    });
    await vi.waitFor(() => expect(broadcasts.some(({ event }) => event === 'settings')).toBe(true));
    const event = broadcasts.find(({ event }) => event === 'settings')!.data as SettingsEvent;
    expect(event.items.find((item) => item.name === 'ALPHA_FALLBACK')).toMatchObject({
      status: 'obscura 0.2.8',
    });
  });

  it('没有状态时各项都没有 status', async () => {
    const { get } = await setup();
    expect((await get()).body.items.some((item) => item.status !== undefined)).toBe(false);
  });

  it('访问控制照旧：Host 不对时 403', async () => {
    const { service } = await setup();
    const response = await service.app.request('/api/settings', {
      headers: { host: 'evil.example:7310' },
    });
    expect(response.status).toBe(403);
  });
});

describe('设置文件里原样留着的部分（ADR-0030）', () => {
  it('没装的插件的块、块里插件没定义的键不在接口里；改别的项时原样写回', async () => {
    const { get, send, settingsPath } = await setup({
      file: {
        LUOLI_NAME: '小璃',
        plugins: {
          gone: { GONE_KEY: 'gone-value' },
          alpha: { ALPHA_COUNT: '7', ALPHA_OLD: 'old-value' },
        },
      },
    });

    const { text, body } = await get();
    expect(text).not.toMatch(/GONE_KEY|gone-value|ALPHA_OLD|old-value|"gone"/);
    expect(itemOf(body, 'ALPHA_COUNT')).toMatchObject({ source: 'file', value: 7 });

    expect((await send('/api/settings', 'PATCH', { ALPHA_COUNT: 8 })).status).toBe(200);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      LUOLI_NAME: '小璃',
      plugins: {
        alpha: { ALPHA_COUNT: '8', ALPHA_OLD: 'old-value' },
        gone: { GONE_KEY: 'gone-value' },
      },
    });
    expect((await get()).text).not.toMatch(/GONE_KEY|ALPHA_OLD/);
  });
});

describe('测试连接与插件的项', () => {
  it('测试连接送了插件的项：not-testable，不测', async () => {
    const { send } = await setup();

    const { status, body } = await send('/api/settings/test', 'POST', { DEMO_TOKEN: 'x' });

    expect(status).toBe(400);
    expect(body.problems).toEqual([
      {
        name: 'DEMO_TOKEN',
        code: 'not-testable',
        text: '测试连接仅可指定接口地址、API key、附加请求头、模型',
      },
    ]);
  });

  it('PATCH 送能由文件给出的凭据的 fileEnv（启动项）：startup，什么都不存', async () => {
    const { send, get } = await setup();

    const { status, body } = await send('/api/settings', 'PATCH', {
      LUOLI_MAX_STEPS: 90,
      OTHER_KEY_FILE: '/tmp/x.pem',
    });

    expect(status).toBe(400);
    expect(body.problems).toEqual([
      { name: 'OTHER_KEY_FILE', code: 'startup', text: '是启动项，不可在运行中修改' },
    ]);
    expect(itemOf((await get()).body, 'LUOLI_MAX_STEPS')).toMatchObject({ value: 80 });
  });
});
