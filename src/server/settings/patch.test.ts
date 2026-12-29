import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { installTools, type ToolDefinition } from '../../core/index.js';
import type { Env } from '../../shared/config.js';
import { testService } from '../test-kit.js';
import type {
  SettingItem,
  SettingsEvent,
  SettingsPatchError,
  SettingsPatchResponse,
} from '../types.js';
import { settingDefinitions, type PluginSettingDefinition } from './definitions.js';
import { readSettingsFile } from './file.js';
import { isLegacyModelItem } from './model-sources.js';
import { panel, parseTestConfig, settingsApi, sleep, waitUntil } from './test-model.js';

const apiKey = 'sk-live-key-0123456789abcdef';

const dirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 装一套：设置文件在临时目录里（file 给了时先写进去），环境变量里有一把 API key；model 给了时有会话管理
 * 和对话接口，回复类的设置经设置来源从当前的设置取；pluginSettings 是插件的项。连着一个 SSE 的面板，收到的事件
 * 记下来
 */
async function setup({
  env = {},
  file,
  model,
  tools = [],
  pluginSettings,
}: {
  env?: Env;
  file?: Record<string, string>;
  model?: MockLanguageModelV4;
  tools?: ToolDefinition[];
  pluginSettings?: readonly PluginSettingDefinition[];
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-patch-'));
  dirs.push(dir);
  const path = join(dir, 'settings.json');
  const parsed = parseTestConfig(
    path,
    {
      LUOLI_BASE_URL: 'https://api.example.com/v1',
      LUOLI_MODEL: 'some-model',
      LUOLI_API_KEY: apiKey,
      ...env,
    },
    { file, ...(pluginSettings ? { pluginSettings } : {}) },
  );
  const service = await testService({
    model,
    tools: installTools(tools, {}).tools,
    settings: { current: parsed.settings },
  });
  const events = await panel(service.request);
  cleanups.push(events.close);

  const { patch, get, logs } = settingsApi(service);
  const itemOf = async (name: string) => (await get()).items.find((item) => item.name === name)!;
  const fileContent = () => readSettingsFile(path);
  return { service, parsed, path, dir, events, patch, get, itemOf, fileContent, logs };
}

/** 接口里能改的项：模型的接口那七项在模型来源里改 */
const editable = settingDefinitions.filter(({ name }) => !isLegacyModelItem(name));

const valueOf = (item: SettingItem) => ('value' in item ? item.value : undefined);

describe('PATCH /api/settings：改一项、几项', () => {
  it('改一项：写进设置文件（0600），GET 看到新值和来历，推一次 settings 事件，日志只记名字', async () => {
    const { patch, itemOf, fileContent, path, events, logs } = await setup();

    const { status, body } = await patch({ LUOLI_MAX_STEPS: 80 });

    expect(status).toBe(200);
    const items = (body as SettingsPatchResponse).items;
    expect(items).toHaveLength(editable.length);
    expect(items.find((item) => item.name === 'LUOLI_MAX_STEPS')).toMatchObject({
      source: 'file',
      value: 80,
      fallback: { source: 'default', value: 50 },
    });
    expect(fileContent()).toEqual({ ok: true, content: { LUOLI_MAX_STEPS: '80' } });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await itemOf('LUOLI_MAX_STEPS')).toMatchObject({ source: 'file', value: 80 });

    await waitUntil(() => events.of('settings').length === 1);
    const event = events.of('settings')[0]!.data as SettingsEvent;
    expect(event.items).toEqual(items);
    expect(logs('settings.changed').map((entry) => entry.fields)).toEqual([
      { changed: ['LUOLI_MAX_STEPS'], restored: [] },
    ]);
  });
});

describe('PATCH /api/settings：校验', () => {
  it('一项不过就都不存：400，问题一次列全，每项带代号、说法和代号带的数', async () => {
    // 插件里能由文件给出的凭据：指着文件的那个环境变量（fileEnv）是启动项
    const privateKey: PluginSettingDefinition = {
      name: 'QWEATHER_PRIVATE_KEY',
      group: 'tools',
      kind: 'secret',
      title: '私钥',
      owner: { plugin: 'qweather', role: 'credential' },
      fileEnv: 'QWEATHER_PRIVATE_KEY_FILE',
    };
    const { patch, fileContent, itemOf, events, logs } = await setup({
      pluginSettings: [privateKey],
    });

    const { status, body } = await patch({
      LUOLI_MAX_STEPS: 80,
      LUOLI_FOO: 1,
      LUOLI_MODEL: 'another-model',
      LUOLI_API_KEY: null,
      LUOLI_WEB_PORT: 8080,
      QWEATHER_PRIVATE_KEY_FILE: 'x',
      LUOLI_TELEGRAM_RICH: 'off',
      LUOLI_KEEP_MESSAGES: '5',
      LUOLI_FIRST_CHUNK_TIMEOUT: 0,
      LUOLI_COMPRESS_TOKENS: 0,
      LUOLI_NAME: '名'.repeat(101),
      LUOLI_WEB_NAME: '小\n明',
    });

    expect(status).toBe(400);
    expect(body).toEqual({
      error: '设置未保存：11 项有误',
      problems: [
        { name: 'LUOLI_FOO', code: 'unknown', text: '不认识的项' },
        // 模型的接口那七项只能经模型来源的接口改，恢复也不行
        { name: 'LUOLI_MODEL', code: 'unknown', text: '不认识的项' },
        { name: 'LUOLI_API_KEY', code: 'unknown', text: '不认识的项' },
        { name: 'LUOLI_WEB_PORT', code: 'startup', text: '是启动项，不可在运行中修改' },
        { name: 'QWEATHER_PRIVATE_KEY_FILE', code: 'startup', text: '是启动项，不可在运行中修改' },
        { name: 'LUOLI_TELEGRAM_RICH', code: 'type', text: '值的类型有误' },
        { name: 'LUOLI_KEEP_MESSAGES', code: 'type', text: '值的类型有误' },
        {
          name: 'LUOLI_FIRST_CHUNK_TIMEOUT',
          code: 'int-range',
          text: '须为 1 至 2147483 之间的整数',
          min: 1,
          max: 2147483,
        },
        { name: 'LUOLI_COMPRESS_TOKENS', code: 'int-min', text: '须为不小于 1 的整数', min: 1 },
        { name: 'LUOLI_NAME', code: 'too-long', text: '不可超过 100 个字符', max: 100 },
        { name: 'LUOLI_WEB_NAME', code: 'control', text: '不可包含换行等控制字符' },
      ],
    } satisfies SettingsPatchError);
    expect(fileContent()).toEqual({ ok: true });
    expect(await itemOf('LUOLI_MAX_STEPS')).toMatchObject({ source: 'default', value: 50 });
    await sleep(20);
    expect(events.of('settings')).toEqual([]);
    expect(logs('settings.changed')).toEqual([]);
  });
});

describe('PATCH /api/settings：登录通知（ADR-0034）', () => {
  it('须在私聊白名单里；两项一起改时按改完的值查；以后从白名单里删掉不拦', async () => {
    const { patch, itemOf, fileContent } = await setup({ env: { LUOLI_TELEGRAM_USERS: '11,22' } });
    const notAllowed = {
      name: 'LUOLI_LOGIN_NOTIFY',
      code: 'not-private-user',
      text: '须为允许私聊的用户',
    };

    expect(await patch({ LUOLI_LOGIN_NOTIFY: '33' })).toEqual({
      status: 400,
      text: expect.any(String),
      body: { error: '设置未保存：1 项有误', problems: [notAllowed] },
    });
    // 同一次修改里加进白名单：照改完的查
    expect((await patch({ LUOLI_LOGIN_NOTIFY: '33', LUOLI_TELEGRAM_USERS: ['33'] })).status).toBe(
      200,
    );
    expect(await itemOf('LUOLI_LOGIN_NOTIFY')).toMatchObject({
      group: 'account',
      kind: 'text',
      source: 'file',
      value: '33',
    });
    // 同一次修改里从白名单里拿掉：不收
    expect(
      (await patch({ LUOLI_LOGIN_NOTIFY: '11', LUOLI_TELEGRAM_USERS: ['33'] })).body,
    ).toMatchObject({ problems: [notAllowed] });
    // 以后单独从白名单里删掉：不拦
    expect((await patch({ LUOLI_TELEGRAM_USERS: ['22'] })).status).toBe(200);
    expect(fileContent()).toMatchObject({
      ok: true,
      content: { LUOLI_LOGIN_NOTIFY: '33', LUOLI_TELEGRAM_USERS: '22' },
    });
    // 清空：不发，也不查
    expect((await patch({ LUOLI_LOGIN_NOTIFY: '' })).status).toBe(200);
  });
});

describe('地址里的凭据（ADR-0034）', () => {
  const secretUrl = 'https://urlowner:hunter2@api.example.com/v1?api-key=sk-in-query&region=us';
  const shownUrl = 'https://***:***@api.example.com/v1?api-key=***&region=***';
  const otherUrl = 'https://spareuser:swordfish@backup.example.com/v1?token=t0k';
  const maskedOther = 'https://***:***@backup.example.com/v1?token=***';

  it('GET、PATCH 的返回、settings 事件里只有抹过的样子：值、退回的值都是；启动项里的 Bot API 地址也是', async () => {
    const { get, patch, events, parsed } = await setup({
      env: {
        LUOLI_EMBEDDING_BASE_URL: secretUrl,
        LUOLI_TELEGRAM_API_URL: 'https://u:p@tg.example.com/bot?key=k3y',
      },
      file: { LUOLI_EMBEDDING_BASE_URL: otherUrl },
    });

    const response = await get();
    expect(response.items.find((item) => item.name === 'LUOLI_EMBEDDING_BASE_URL')).toMatchObject({
      source: 'file',
      value: maskedOther,
      fallback: { source: 'env', value: shownUrl },
    });
    // 启动项照原样交给 GET（测试的服务不带启动项，直接看解析出来的）
    expect(parsed.startup.find((item) => item.name === 'LUOLI_TELEGRAM_API_URL')).toEqual({
      name: 'LUOLI_TELEGRAM_API_URL',
      value: 'https://***:***@tg.example.com/bot?key=***',
    });

    const patched = await patch({ LUOLI_MAX_STEPS: 80 });
    await waitUntil(() => events.of('settings').length > 0);
    for (const text of [JSON.stringify(response), patched.text, events.of('settings')[0]!.raw]) {
      for (const secret of [
        'urlowner',
        'hunter2',
        'sk-in-query',
        'spareuser',
        'swordfish',
        't0k',
        'k3y',
      ]) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it('原样送回抹过的样子（几项一起送）：地址算没改，原值留着，别的照改', async () => {
    const { patch, fileContent, parsed, itemOf } = await setup({
      env: { LUOLI_EMBEDDING_BASE_URL: secretUrl },
    });

    const { status } = await patch({
      LUOLI_EMBEDDING_BASE_URL: shownUrl,
      LUOLI_EMBEDDING_MODEL: 'another-model',
    });

    expect(status).toBe(200);
    // 环境变量里的照旧是环境变量里的，不写进设置文件
    expect(fileContent()).toEqual({
      ok: true,
      content: { LUOLI_EMBEDDING_MODEL: 'another-model' },
    });
    expect(parsed.settings.values().LUOLI_EMBEDDING_BASE_URL).toBe(secretUrl);
    expect(await itemOf('LUOLI_EMBEDDING_BASE_URL')).toMatchObject({
      source: 'env',
      value: shownUrl,
    });

    // 在设置文件里的也一样：原值留着
    expect((await patch({ LUOLI_EMBEDDING_BASE_URL: otherUrl })).status).toBe(200);
    expect(
      (
        await patch({
          LUOLI_EMBEDDING_BASE_URL: ` ${maskedOther} `,
          LUOLI_EMBEDDING_MODEL: 'third-model',
        })
      ).status,
    ).toBe(200);
    expect(parsed.settings.values().LUOLI_EMBEDDING_BASE_URL).toBe(otherUrl);
    expect(fileContent()).toMatchObject({ content: { LUOLI_EMBEDDING_BASE_URL: otherUrl } });
  });

  it('照着抹过的样子改了别处、留着 ***：拒收，什么都不存；填了完整的地址照常', async () => {
    const { patch, parsed, fileContent } = await setup({
      env: { LUOLI_EMBEDDING_BASE_URL: secretUrl },
    });
    const problem = {
      name: 'LUOLI_EMBEDDING_BASE_URL',
      code: 'masked-url',
      text: '地址中的 *** 是隐藏的原值，请填写完整的地址',
    };

    for (const value of [
      'https://***:***@other.example.com/v1?api-key=***&region=***',
      'https://***:***@api.example.com/v2?api-key=***&region=***',
      'https://api.example.com/v1?api-key=***',
    ]) {
      expect(
        await patch({ LUOLI_EMBEDDING_BASE_URL: value, LUOLI_EMBEDDING_MODEL: 'another-model' }),
      ).toEqual({
        status: 400,
        text: expect.any(String),
        body: { error: '设置未保存：1 项有误', problems: [problem] },
      });
    }
    expect(parsed.settings.values().LUOLI_EMBEDDING_BASE_URL).toBe(secretUrl);
    expect(fileContent()).toEqual({ ok: true });

    expect((await patch({ LUOLI_EMBEDDING_BASE_URL: otherUrl })).status).toBe(200);
    expect(parsed.settings.values().LUOLI_EMBEDDING_BASE_URL).toBe(otherUrl);
  });
});

describe('PATCH /api/settings：恢复、空值、没有变化', () => {
  it('恢复：从文件里拿掉，退回环境变量或默认值；恢复一个本来不在文件里的项什么都不做', async () => {
    const { patch, itemOf, fileContent, events, logs } = await setup({
      env: { LUOLI_NAME: '环境里的' },
      file: { LUOLI_NAME: '文件里的', LUOLI_MAX_STEPS: '80' },
    });

    expect((await patch({ LUOLI_NAME: null, LUOLI_MAX_STEPS: null })).status).toBe(200);
    expect(fileContent()).toEqual({ ok: true, content: {} });
    expect(await itemOf('LUOLI_NAME')).toMatchObject({ source: 'env', value: '环境里的' });
    expect(await itemOf('LUOLI_MAX_STEPS')).toMatchObject({ source: 'default', value: 50 });
    expect(logs('settings.changed').map((entry) => entry.fields)).toEqual([
      { changed: [], restored: ['LUOLI_NAME', 'LUOLI_MAX_STEPS'] },
    ]);
    await waitUntil(() => events.of('settings').length === 1);

    const again = await patch({ LUOLI_KEEP_MESSAGES: null });
    expect(again.status).toBe(200);
    expect((again.body as SettingsPatchResponse).items).toHaveLength(editable.length);
    await sleep(20);
    expect(events.of('settings')).toHaveLength(1);
    expect(logs('settings.changed')).toHaveLength(1);
  });
});

describe('PATCH /api/settings：写失败、并发、退出', () => {
  it.skipIf(process.getuid?.() === 0)(
    '写设置文件失败：500，内存里的不变，不推事件；日志记一行 settings.write_failed',
    async () => {
      const { patch, itemOf, dir, events, logs } = await setup();
      chmodSync(dir, 0o500);

      const { status, body } = await patch({ LUOLI_MAX_STEPS: 80 });

      expect(status).toBe(500);
      expect(body).toEqual({ error: '设置未保存：设置文件写入失败' });
      chmodSync(dir, 0o700);
      expect(await itemOf('LUOLI_MAX_STEPS')).toMatchObject({ source: 'default', value: 50 });
      await sleep(20);
      expect(events.of('settings')).toEqual([]);
      expect(logs('settings.write_failed')).toHaveLength(1);
      expect(logs('settings.write_failed')[0]!.fields.error).toMatch(/EACCES/);
      expect(logs('settings.changed')).toEqual([]);
    },
  );

  it('同时来的两次修改都落下', async () => {
    const { patch, fileContent, get } = await setup();

    const results = await Promise.all([
      patch({ LUOLI_MAX_STEPS: 80 }),
      patch({ LUOLI_KEEP_MESSAGES: 5 }),
    ]);

    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(fileContent()).toEqual({
      ok: true,
      content: { LUOLI_MAX_STEPS: '80', LUOLI_KEEP_MESSAGES: '5' },
    });
    const values = Object.fromEntries(
      (await get()).items.map((item) => [item.name, valueOf(item)]),
    );
    expect([values.LUOLI_MAX_STEPS, values.LUOLI_KEEP_MESSAGES]).toEqual([80, 5]);
  });
});

describe('访问控制与密钥', () => {
  it('不是 JSON 的 415，Host 不对 403，请求体超过 64 KB 被拒', async () => {
    const { service, patch, fileContent } = await setup();

    const text = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ values: { LUOLI_MAX_STEPS: 80 } }),
    });
    expect(text.status).toBe(415);
    const host = await service.app.request('/api/settings', {
      method: 'PATCH',
      headers: { host: 'evil.example:7310', 'content-type': 'application/json' },
      body: JSON.stringify({ values: { LUOLI_MAX_STEPS: 80 } }),
    });
    expect(host.status).toBe(403);
    const big = await patch({ LUOLI_NAME: 'x'.repeat(70 * 1024) });
    expect(big.status).toBe(413);
    expect(fileContent()).toEqual({ ok: true });
  });

  it('响应、事件、日志里没有密钥的值；日志里没有任何设置的值', async () => {
    const { service, patch, get, events } = await setup({
      env: { LUOLI_WEB_NAME: '环境里的名字-3c9d' },
    });

    const responses = [
      (
        await patch({
          LUOLI_NAME: '新名字-7f1a',
          LUOLI_COMPRESS_TOKENS: 987654,
          LUOLI_WEB_NAME: '盖过-5e2b',
        })
      ).text,
      (await patch({ LUOLI_WEB_NAME: null })).text,
      (await patch({ LUOLI_KEEP_MESSAGES: 0 })).text,
      JSON.stringify(await get()),
    ];
    await waitUntil(() => events.of('settings').length === 2);

    const everything = [...responses, ...events.received.map((item) => item.raw)].join('\n');
    expect(everything).not.toContain(apiKey);
    const logs = JSON.stringify(service.entries);
    for (const value of [apiKey, '新名字-7f1a', '987654', '盖过-5e2b', '环境里的名字-3c9d']) {
      expect(logs).not.toContain(value);
    }
  });
});
