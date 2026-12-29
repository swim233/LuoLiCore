import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool } from '../../core/index.js';
import { defineService } from '../../plugin-api.js';
import { declarePlugin, type PluginDeclaration } from '../plugin-host/declaration.js';
import { loadServerConfig } from '../config.js';
import { checkPlugins } from '../plugins.js';
import { fakeDocs } from '../services/test-services.js';
import { closeAll } from '../../net/test-server.js';

// 插件的项并进设置的那张表（ADR-0023）以后，写回设置文件时不丢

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

function pem(): string {
  return generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
}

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
