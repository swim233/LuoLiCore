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
import type { SettingsPatchError, SettingsResponse } from '../types.js';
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

describe('GET /api/settings', () => {
  it('响应的全文里没有 API key、Bot token、标了密钥的凭据的值，也没有凭据文件的路径', async () => {
    const { get } = await setup();
    const { text } = await get();

    for (const secret of [apiKeyInEnv, apiKeyInFile, botToken, 'ABC-def', demoToken]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain(otherKeyFile);
  });
});
