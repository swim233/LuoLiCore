import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool } from '../../core/index.js';
import { defineService } from '../../plugin-api.js';
import { declarePlugin, type PluginDeclaration } from '../plugin-host/declaration.js';
import { loadServerConfig, parseServerConfig } from '../config.js';
import { checkPlugins } from '../plugins.js';
import { fakeDocs } from '../services/test-services.js';
import { closeAll } from '../../net/test-server.js';
import { maxMultilineChars, settingDefinitions } from './definitions.js';

// 插件的项并进设置的那张表（ADR-0023）：三层合并、三处校验、启动项、写回设置文件

afterEach(closeAll);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-plugin-settings-'));
  dirs.push(dir);
  return dir;
}

const base = { LUOLI_BASE_URL: 'https://api.example.com/v1', LUOLI_MODEL: 'some-model' };

/**
 * 一个插件：两项凭据（主机名、多行的私钥，私钥能由 ACME_KEY_FILE 指的文件给出）、两个设置项、一个服务 acme
 * （它自动有两项限制）、一个用主机名的工具
 */
function acme(): PluginDeclaration {
  return declarePlugin({
    name: 'acme',
    credentials: [
      { name: 'ACME_HOST', title: '主机名' },
      {
        name: 'ACME_KEY',
        title: '私钥',
        secret: true,
        multiline: true,
        fileEnv: 'ACME_KEY_FILE',
      },
    ],
    settings: [
      { name: 'ACME_COUNT', title: '条数', kind: 'int', default: 5, min: 1, max: 10, unit: '条' },
      { name: 'ACME_FALLBACK', title: '退路', kind: 'switch', default: true },
    ],
    services: [
      defineService({
        name: 'acme',
        title: '示例',
        summary: '测试用',
        env: ['ACME_HOST', 'ACME_KEY'],
        baseUrl: 'http://127.0.0.1:9',
        endpoints: [{ id: 'item', title: '条目', path: '/item', query: [] }],
        limits: { minIntervalSeconds: 600, maxRequestsPerDay: 300 },
        docs: fakeDocs('acme', ['item']),
      }),
    ],
    tools: [
      defineTool({
        name: 'acme_tool',
        description: '测试用',
        input: z.object({}),
        env: ['ACME_HOST'],
        execute: () => 'ok',
      }),
    ],
  });
}

/** 插件的项（经 checkPlugins 推出来） */
function pluginSettings() {
  const checked = checkPlugins([acme()]);
  if (!checked.ok) throw new Error(checked.error);
  return checked.settings;
}

function parse(env: Record<string, string>, file?: Record<string, unknown>) {
  return parseServerConfig(
    { ...base, ...env },
    {
      systemUser: () => 'alice',
      pluginSettings: pluginSettings(),
      ...(file ? { file: { ok: true, content: file } } : {}),
    },
  );
}

function errorOf(env: Record<string, string>, file?: Record<string, unknown>): string {
  const result = parse(env, file);
  if (result.ok) throw new Error('应当报错');
  return result.error;
}

function pem(): string {
  return generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
}

describe('插件的项和原有的项同样合并', () => {
  it('默认值、环境变量、设置文件三层：设置文件的盖过环境变量，空字符串算未设置、不退回环境变量', () => {
    const result = parse(
      { ACME_HOST: 'env.example.com', ACME_COUNT: '3', ACME_FALLBACK: 'off' },
      { ACME_HOST: 'file.example.com', ACME_COUNT: '' },
    );
    if (!result.ok) throw new Error(result.error);
    const { settings } = result;

    expect(settings.pluginValue('ACME_HOST')).toBe('file.example.com');
    expect(settings.pluginValue('ACME_COUNT')).toBe(5);
    expect(settings.pluginValue('ACME_FALLBACK')).toBe(false);
    expect(settings.pluginValue('ACME_KEY')).toBeUndefined();
    expect(settings.pluginValue('ACME_MAX_REQUESTS_PER_DAY')).toBe(300);
    expect(settings.pluginValue('ACME_MIN_INTERVAL_MINUTES')).toBe(10);
    expect(settings.pluginItems().find((item) => item.name === 'ACME_HOST')).toEqual({
      name: 'ACME_HOST',
      source: 'file',
      raw: 'file.example.com',
      value: 'file.example.com',
      fallback: { source: 'env', raw: 'env.example.com', value: 'env.example.com' },
    });
    expect(settings.pluginItems().find((item) => item.name === 'ACME_COUNT')).toEqual({
      name: 'ACME_COUNT',
      source: 'file',
      value: 5,
      fallback: { source: 'env', raw: '3', value: 3 },
    });
    // 原有的项照旧
    expect(settings.items()).toHaveLength(settingDefinitions.length);
    expect(settings.values().LUOLI_MAX_STEPS).toBe(50);
  });

  it('值不合规时启动报错，落在对的那一块；插件的项都不是必填（缺凭据不算配置有误）', () => {
    expect(errorOf({ ACME_COUNT: '11', ACME_FALLBACK: 'yes' })).toBe(
      [
        '环境变量有误：',
        '- ACME_COUNT 须为 1 至 10 之间的整数',
        '- ACME_FALLBACK 仅可为 on 或 off',
      ].join('\n'),
    );
    expect(errorOf({}, { ACME_MAX_REQUESTS_PER_DAY: '0', ACME_HOST: 'a\nb' })).toMatch(
      /^设置文件有误（.+）：\n- ACME_HOST 不可包含换行等控制字符\n- ACME_MAX_REQUESTS_PER_DAY 须为 1 至 1000000 之间的整数$/,
    );
    expect(parse({}).ok).toBe(true);
  });

  it('设置文件里写插件的项不再报启动项；fileEnv 的变量仍是启动项；不在清单里的插件留下的项报不认识', () => {
    expect(parse({}, { ACME_HOST: 'h.example.com', ACME_KEY: pem() }).ok).toBe(true);
    expect(errorOf({}, { ACME_KEY_FILE: '/srv/key.pem', OLD_PLUGIN_KEY: 'x' })).toMatch(
      /^设置文件有误（.+）：\n- ACME_KEY_FILE 是启动项，不可写在设置文件中\n- 不认识的项 OLD_PLUGIN_KEY$/,
    );
  });

  it('多行的凭据：换行可以有（\\r\\n、\\r 规整成 \\n），别的控制字符不许，最多 16000 个字符；别的项照旧不许换行', () => {
    const key = pem();
    const result = parse({ ACME_KEY: key.replaceAll('\n', '\r\n') });
    expect(result.ok && result.settings.pluginValue('ACME_KEY')).toBe(key.trim());
    expect(parse({ ACME_KEY: key.replaceAll('\n', '\r') }).ok).toBe(true);

    // 多行的项报的是「换行以外的」（ADR-0023：原来的说法像在说不许换行）
    expect(errorOf({ ACME_KEY: `${key}\u0007` })).toBe(
      '环境变量有误：\n- ACME_KEY 不可包含换行以外的控制字符',
    );
    expect(errorOf({ ACME_KEY: 'k'.repeat(maxMultilineChars + 1) })).toBe(
      `环境变量有误：\n- ACME_KEY 不可超过 ${maxMultilineChars} 个字符`,
    );
    expect(errorOf({ LUOLI_NAME: '小\n璃' })).toBe(
      '环境变量有误：\n- LUOLI_NAME 不可包含换行等控制字符',
    );
  });

  it('报错里没有值', () => {
    const secret = 'acme-secret-9f8e7d6c5b4a';
    const error = errorOf(
      { ACME_KEY: `${secret}\u0000`, ACME_COUNT: secret },
      { ACME_HOST: `${secret}\n`, ACME_FALLBACK: secret },
    );
    expect(error).not.toContain(secret);
  });
});

describe('写回设置文件', () => {
  it('从面板改别的项时整份写回：插件的项照原样保留在它的块里（多行的私钥也是），键照表里的次序；读回来能用', async () => {
    const dir = tempDir();
    const path = join(dir, 'settings.json');
    const key = pem().trim();
    writeFileSync(
      path,
      JSON.stringify({
        plugins: { acme: { ACME_COUNT: '7', ACME_KEY: key, ACME_HOST: 'h.example' } },
        LUOLI_NAME: '小璃',
      }),
    );
    const env = { ...base, LUOLI_DB: join(dir, 'luoli.db') };
    const first = loadServerConfig(env, { pluginSettings: pluginSettings() });
    if (!first.ok) throw new Error(first.error);

    const result = await first.settings.update({ LUOLI_MAX_STEPS: 90 });
    expect(result.ok && result.change?.changed).toEqual(['LUOLI_MAX_STEPS']);

    const written = JSON.parse(readFileSync(path, 'utf8')) as {
      plugins: { acme: Record<string, string> };
    };
    expect(Object.keys(written)).toEqual(['LUOLI_NAME', 'LUOLI_MAX_STEPS', 'plugins']);
    expect(Object.keys(written.plugins)).toEqual(['acme']);
    expect(Object.keys(written.plugins.acme)).toEqual(['ACME_HOST', 'ACME_KEY', 'ACME_COUNT']);
    expect(written.plugins.acme.ACME_KEY).toBe(key);
    expect(first.settings.pluginValue('ACME_COUNT')).toBe(7);

    const again = loadServerConfig(env, { pluginSettings: pluginSettings() });
    if (!again.ok) throw new Error(again.error);
    expect(again.settings.pluginValue('ACME_KEY')).toBe(key);
    expect(again.settings.values().LUOLI_MAX_STEPS).toBe(90);
  });
});
