import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { claim, isEditor } from './single.js';

const root = (name: string) => `/没有这个目录/${process.pid}/${name}`;

it('同一个工作区的第二份拿到第一份的地址；别的工作区不受影响', async () => {
  expect(await claim(root('a'), 'http://127.0.0.1:1')).toBeUndefined();
  expect(await claim(root('a'), 'http://127.0.0.1:2')).toBe('http://127.0.0.1:1');
  expect(await claim(root('b'), 'http://127.0.0.1:3')).toBeUndefined();
});

it('开着的那一份被强行结束以后，马上能再开', async () => {
  const code = `
    import { claim } from ${JSON.stringify(new URL('./single.ts', import.meta.url).href)};
    await claim(${JSON.stringify(root('c'))}, 'http://127.0.0.1:4');
    console.log('好了');
    setInterval(() => {}, 1000);`;
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', code],
    { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await once(child.stdout, 'data');
  expect(await claim(root('c'), 'http://127.0.0.1:5')).toBe('http://127.0.0.1:4');
  child.kill('SIGKILL');
  await once(child, 'exit');
  expect(await claim(root('c'), 'http://127.0.0.1:5')).toBeUndefined();
});

it.each([
  ['编辑器', '{"state":"idle","errors":[]}', true],
  ['别的程序答的网页', '<!doctype html>', false],
  ['别的程序答的 JSON', 'null', false],
  ['占着端口不答话的', undefined, false],
])('端口上开着的是不是编辑器：%s', async (_, body, expected) => {
  const server = createServer((_req, res) => body !== undefined && res.end(body));
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const { port } = server.address() as AddressInfo;
  expect(await isEditor(`http://127.0.0.1:${port}`)).toBe(expected);
  server.closeAllConnections();
  server.close();
});
