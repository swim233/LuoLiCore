import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { Logger } from '../../core/index.js';
import { watchPlugins, type PluginWatcher } from './watch.js';

// 盯着数据目录的 plugins/（ADR-0030）：插件目录里的文件变了，静下来以后重新加载那一个插件（真的 fs.watch，时限
// 缩到 250 毫秒；连着改的几次之间隔 30 毫秒，机器忙、计时器晚到 200 毫秒以内也不会多重新加载一次）

const delay = 250;
const temps: string[] = [];
const watchers: PluginWatcher[] = [];
afterEach(() => {
  for (const watcher of watchers.splice(0)) watcher.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 等到 check 成立（最多 5 秒） */
async function until(check: () => boolean): Promise<void> {
  for (let waited = 0; !check() && waited < 5000; waited += 20) await wait(20);
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'luoli-watch-'));
  temps.push(root);
  mkdirSync(join(root, 'alpha', 'lib'), { recursive: true });
  mkdirSync(join(root, 'beta'));
  mkdirSync(join(root, '.cache'));
  const reloaded: string[] = [];
  const logs: string[] = [];
  const logger: Logger = {
    info: () => {},
    warn: (_fields, msg) => void logs.push(msg),
    error: (_fields, msg) => void logs.push(msg),
  };
  watchers.push(
    watchPlugins({ root, reload: async (dir) => void reloaded.push(dir), logger, delay }),
  );
  return { root, reloaded, logs };
}

it('一个插件目录里的文件（含子目录）接连改了几次：静下来以后只重新加载这一个插件一次；两个插件各一次', async () => {
  const { root, reloaded } = setup();
  await wait(50);
  writeFileSync(join(root, 'alpha', 'index.ts'), '1');
  await wait(30);
  writeFileSync(join(root, 'alpha', 'lib', 'sub.ts'), '2');
  await wait(30);
  writeFileSync(join(root, 'alpha', 'index.ts'), '3');
  writeFileSync(join(root, 'beta', 'index.ts'), '4');
  await until(() => reloaded.length >= 2);
  await wait(delay * 2);

  expect(reloaded.sort()).toEqual([join(root, 'alpha'), join(root, 'beta')]);
});

it('测试文件、点开头的、根目录下直接放的文件变了不算；新放进来的目录、删掉的目录算', async () => {
  const { root, reloaded } = setup();
  await wait(50);
  writeFileSync(join(root, 'alpha', 'index.test.ts'), '1');
  writeFileSync(join(root, 'alpha', 'test-server.ts'), '1');
  writeFileSync(join(root, '.cache', 'x.ts'), '1');
  writeFileSync(join(root, 'package.json'), '{}');
  await wait(delay * 3);
  expect(reloaded).toEqual([]);

  mkdirSync(join(root, 'gamma'));
  writeFileSync(join(root, 'gamma', 'index.ts'), '1');
  rmSync(join(root, 'beta'), { recursive: true });
  await until(() => reloaded.length >= 2);
  await wait(delay * 2);
  expect(reloaded.sort()).toEqual([join(root, 'beta'), join(root, 'gamma')]);
});

it('关掉以后不再重新加载（排着的也不做）', async () => {
  const { root, reloaded } = setup();
  await wait(50);
  writeFileSync(join(root, 'alpha', 'index.ts'), '1');
  await wait(10);
  watchers.splice(0).forEach((watcher) => watcher.close());
  await wait(delay * 3);
  expect(reloaded).toEqual([]);
});

it('整个根目录被删掉：里面的插件照删掉的目录重新加载，记一行日志说不再盯', async () => {
  const { root, reloaded, logs } = setup();
  await wait(50);
  rmSync(root, { recursive: true });
  await until(() => new Set(reloaded).size >= 2 && logs.length > 0);
  await wait(delay * 2);

  expect([...new Set(reloaded)].sort()).toEqual([join(root, 'alpha'), join(root, 'beta')]);
  expect(logs).toEqual(['plugins.watch_stopped']);
});
