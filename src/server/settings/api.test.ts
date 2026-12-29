import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool } from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll, ok, onClose, onlyLoopback, serve } from '../../net/test-server.js';
import { declarePlugin } from '../plugin-host/declaration.js';
import { parseServerConfig } from '../config.js';
import { openFeedsDb } from '../feeds-db.js';
import { fakeService, tempDir } from '../services/test-services.js';
import { testPlugins, testService } from '../test-kit.js';
import type { PluginStatuses } from '../plugin-host/declaration.js';
import type { SettingItem, SettingsPatchError, SettingsResponse } from '../types.js';
import { settingDefinitions } from './definitions.js';
import { isLegacyModelItem } from './model-sources.js';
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
        LUOLI_EMBEDDING_API_KEY: `${apiKeyInFile}-embed`,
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
    LUOLI_EMBEDDING_BASE_URL: 'https://embed.example.com/v1',
    LUOLI_EMBEDDING_API_KEY: `${apiKeyInEnv}-embed`,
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
  ['get_user_location', '查询位置'],
  ['set_location_interval', '调整上报间隔'],
  ['get_location_history', '查询历史位置'],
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
  it('37 项照表里的次序（没有模型的接口那七项），插件的项接在后面；值、来历、恢复以后的值、默认值、范围对；密钥只给有没有设置', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(body.items.map((item) => item.name)).toEqual([
      ...settingDefinitions.map(({ name }) => name).filter((name) => !isLegacyModelItem(name)),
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
    // 没单独存着来源时由那七项合出一个
    expect(body.modelSources).toEqual({
      using: 'default',
      sources: [
        {
          id: 'default',
          name: '默认',
          baseURL: 'https://api.example.com/v1',
          apiKeySet: true,
          headersSet: false,
          models: [{ id: 'some-model', contextLimit: null, images: true }],
          currentModel: 'some-model',
          sessionHeader: true,
          filesApi: false,
          filesApiDays: 7,
        },
      ],
      purposes: {},
    });
    expect(itemOf(body, 'LUOLI_EMBEDDING_BASE_URL')).toEqual({
      name: 'LUOLI_EMBEDDING_BASE_URL',
      group: 'model',
      kind: 'url',
      source: 'env',
      required: false,
      value: 'https://embed.example.com/v1',
    });
    expect(itemOf(body, 'LUOLI_EMBEDDING_API_KEY')).toEqual({
      name: 'LUOLI_EMBEDDING_API_KEY',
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

  it('响应的全文里没有 API key、Bot token、标了密钥的凭据的值，也没有凭据文件的路径', async () => {
    const { get } = await setup();
    const { text } = await get();

    for (const secret of [apiKeyInEnv, apiKeyInFile, botToken, 'ABC-def', demoToken]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain(otherKeyFile);
  });
});
