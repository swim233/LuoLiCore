import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { prepareDataPluginsDir } from './hooks.js';

// 插件模块的解析钩子（ADR-0030）。vitest 的模块加载不走 node 的钩子，这里另起一个 node 进程（带 tsx），照核心服务
// 那样装上钩子，再导入临时目录（仓库外面，引不到仓库的 node_modules）里的插件

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 子进程：装上钩子（根目录是 argv 里给的路径，zod 照本测试文件解析），带版本号导入插件，打出它的 result */
const script = `
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [hooksUrl, root, parentURL] = process.argv.slice(2);
const { installPluginHooks } = await import(hooksUrl);
installPluginHooks({ roots: [root], bare: { zod: { specifier: 'zod', parentURL } } });
const plugin = await import(pathToFileURL(join(root, 'p', 'index.mjs')).href + '?v=7');
console.log(JSON.stringify(plugin.result));
`;

it('数据目录的路径经过符号链接：插件照真实路径导入，引的 zod 照样接到给定的那一份，版本号照样传给子模块', async () => {
  const base = mkdtempSync(join(tmpdir(), 'luoli-hooks-'));
  temps.push(base);
  mkdirSync(join(base, 'real'));
  symlinkSync(join(base, 'real'), join(base, 'link'));
  // 经符号链接给出的数据目录的 plugins/
  const root = join(base, 'link', 'plugins');
  prepareDataPluginsDir(root);
  mkdirSync(join(root, 'p', 'lib'), { recursive: true });
  writeFileSync(
    join(root, 'p', 'index.mjs'),
    `import { z } from 'zod';
import { sub } from './lib/sub.mjs';
export const result = { zod: typeof z.object, entry: import.meta.url, sub };
`,
  );
  writeFileSync(join(root, 'p', 'lib', 'sub.mjs'), 'export const sub = import.meta.url;\n');
  writeFileSync(join(base, 'run.mjs'), script);

  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import',
    import.meta.resolve('tsx'),
    join(base, 'run.mjs'),
    new URL('./hooks.ts', import.meta.url).href,
    root,
    import.meta.url,
  ]);

  const result = JSON.parse(stdout) as { zod: string; entry: string; sub: string };
  expect(result.zod).toBe('function');
  // node 用的是真实路径
  expect(result.entry).toMatch(/\/real\/plugins\/p\/index\.mjs\?v=7$/);
  expect(result.sub).toMatch(/\/real\/plugins\/p\/lib\/sub\.mjs\?v=7$/);
});
