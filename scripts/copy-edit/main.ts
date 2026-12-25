/* pnpm copy：文案编辑器，给用户一个人在本机改网页面板上的字，改动写回这个工作区的源代码。
   只监听 127.0.0.1。只能在单独的工作区里跑，不在主工作区里。端口可以用环境变量 COPY_PORT 换（开发、验收用）。 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createServer } from 'vite';
import { Checker } from './check.js';
import { PAGE_BASE, copyEditor } from './plugin.js';
import type { Ready } from './plugin.js';
import { claim, isEditor } from './single.js';
import { Store } from './store.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.env.COPY_PORT ?? 5310);
const url = `http://127.0.0.1:${port}`;

function refuse(why: string): never {
  console.error(why);
  process.exit(1);
}

const git = (...args: string[]) =>
  resolve(root, execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim());
if (git('rev-parse', '--git-dir') === git('rev-parse', '--git-common-dir'))
  refuse('此处是主工作区。请在单独的工作区中运行 pnpm copy。');

const RUNNING = '文案编辑器已在运行：';
const theirs = await claim(root, url);
if (theirs !== undefined) refuse(RUNNING + theirs);

const web = join(root, 'src/web');
const config = join(web, 'vite.config.ts');
const cache = join(root, 'node_modules/.cache/copy-edit');
const page = join(cache, 'page');
mkdirSync(cache, { recursive: true });

/* 编辑页打包成静态文件再给出：它不连热更新，保存以后不会跟着源代码刷新。
   另起一个进程打：vite build 会把 NODE_ENV 改成 production，同一个进程里的开发服务会跟着变成正式模式 */
const vite = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin');
const buildPage = () =>
  promisify(execFile)(
    process.execPath,
    [
      join(vite, 'vite.js'),
      'build',
      join(web, 'dev/copy'),
      ...['--config', config, '--base', PAGE_BASE, '--outDir', page, '--emptyOutDir'],
      ...['--logLevel', 'warn'],
    ],
    { cwd: root },
  );

const checker = new Checker(root, cache);
/** 端口占住以后才读改动记录、打包；这之前来的请求等着 */
const ready = Promise.withResolvers<Ready>();
const server = await createServer({
  root: web,
  configFile: config,
  cacheDir: join(cache, 'vite'),
  logLevel: 'warn',
  server: { host: '127.0.0.1', port, strictPort: true },
  plugins: [copyEditor({ ready: ready.promise, checker, port })],
});

const stop = () => {
  checker.stop();
  process.exit(0);
};
// Ctrl+C、被停掉、关终端
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);

try {
  await server.listen();
} catch (e) {
  if (!(e instanceof Error && e.message.includes('already in use'))) throw e;
  refuse((await isEditor(url)) ? RUNNING + url : `端口 ${port} 已被占用。`);
}
const store = new Store(root, (file) => checker.touched(file));
if (store.setAside)
  console.log(`改动记录已损坏，已另存为 ${store.setAside}。此前的修改仍在源代码中，无法在此撤销。`);
// 上次改的还在：检查的结果没有存下来，重新查一遍
for (const file of store.changedFiles()) checker.touched(file);
await buildPage();
ready.resolve({ store, page });
console.log(`文案编辑器：${url}\n按 Ctrl+C 停止。`);
