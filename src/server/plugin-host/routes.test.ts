import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from 'cordis';
import { afterEach, expect, it } from 'vitest';
import { testService } from '../test-kit.js';
import type { ErrorResponse, PluginCommandResponse } from '../types.js';
import { trialPlugins, type PluginTrial } from './trial.js';

// 插件的指令的接口（ADR-0030，CLI 用）：经真的宿主装上一个插件，再经服务的接口（app.request，不起端口）执行

const roots: string[] = [];
const trials: PluginTrial[] = [];
afterEach(async () => {
  for (const trial of trials.splice(0)) await trial.dispose();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 插件 greeter：/hello（标明仅限 owner）回它拿到的；/boom 抛错；/hold 等到被中止，记下中止了没有 */
async function setup() {
  const aborted: boolean[] = [];
  const root = mkdtempSync(join(tmpdir(), 'luoli-command-routes-'));
  roots.push(root);
  mkdirSync(join(root, 'g'));
  writeFileSync(join(root, 'g', 'index.ts'), '');
  const module = {
    name: 'greeter',
    inject: ['commands'],
    apply(ctx: Context) {
      ctx.commands.register('hello', {
        description: '打个招呼',
        ownerOnly: true,
        run: ({ platform, args, author, conversationId }) =>
          `你好，${args}（${platform}，${author}，${conversationId ?? '没有会话'}）`,
      });
      ctx.commands.register('boom', {
        description: '抛错',
        run: () => {
          throw new Error('坏了');
        },
      });
      ctx.commands.register('hold', {
        description: '等着',
        run: ({ signal }) =>
          new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => {
              aborted.push(true);
              resolve();
            }),
          ),
      });
    },
  };
  const trial = await trialPlugins({ dirs: [join(root, 'g')], importer: async () => module });
  trials.push(trial);
  const service = await testService({ commands: trial.host.commands });
  const post = (name: string, body: unknown, init: RequestInit = {}) =>
    service.request(`/api/commands/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...init,
    });
  return { service, post, aborted, commands: trial.host.commands };
}

it('执行插件的指令：平台是 cli，参数去掉首尾空白，名字不分大小写；带了会话就交给插件；仅限 owner 的不拦', async () => {
  const { post, service } = await setup();

  const first = await post('hello', { author: 'Bob', args: '  世界 ' });
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual<PluginCommandResponse>({
    ok: true,
    text: '你好，世界（cli，Bob，没有会话）',
  });
  const cli = await service.storage.createConversation({ platform: 'cli' });
  const second = await post('HELLO', { author: 'Bob', conversationId: cli });
  expect(await second.json()).toEqual({ ok: true, text: `你好，（cli，Bob，${cli}）` });
});

it('带的会话要在、要是 CLI 的会话，不然 400（CLI 收到 404 会改发普通消息）：不让 CLI 冒充别的平台的会话', async () => {
  const { post, service } = await setup();
  const group = await service.storage.createConversation({
    platform: 'telegram',
    platformConversationId: '-100',
  });
  const web = await service.storage.createConversation({ platform: 'web' });

  const missing = await post('hello', { author: 'Bob', conversationId: 'nosuch' });
  expect(missing.status).toBe(400);
  expect(await missing.json()).toEqual<ErrorResponse>({ error: '没有这个会话' });
  const telegram = await post('hello', { author: 'Bob', conversationId: group });
  expect(telegram.status).toBe(400);
  expect(await telegram.json()).toEqual<ErrorResponse>({
    error: '这是Telegram的会话，不能从CLI执行指令',
  });
  const page = await post('hello', { author: 'Bob', conversationId: web });
  expect(page.status).toBe(400);
  expect(await page.json()).toEqual<ErrorResponse>({ error: '这是网页的会话，不能从CLI执行指令' });
});

it('没有这条指令 404（先于请求体：参数超长也是 404）；出错回那一句；有这条指令而请求体不对 400；正在退出 503', async () => {
  const { post, service } = await setup();

  const missing = await post('nosuch', { author: 'Bob' });
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual<ErrorResponse>({ error: '没有指令 /nosuch' });
  const long = '长'.repeat(5000);
  expect((await post('nosuch', { author: 'Bob', args: long })).status).toBe(404);
  const failed = await post('boom', { author: 'Bob' });
  expect(await failed.json()).toEqual({ ok: false, error: '指令执行失败' });
  expect((await post('hello', { args: '没有发言人' })).status).toBe(400);
  expect((await post('hello', { author: 'Bob', args: long })).status).toBe(400);

  service.closing();
  const leaving = await post('hello', { author: 'Bob' });
  expect(leaving.status).toBe(503);
  expect(await leaving.json()).toEqual({ error: '核心服务正在退出' });
});

it('核心服务开始退出：正在执行的中止，结果标成中止了', async () => {
  const { post, commands, aborted } = await setup();

  const responding = post('hold', { author: 'Bob' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  commands.close();
  const response = await responding;

  expect(await response.json()).toEqual({ ok: false, error: '指令执行失败', aborted: true });
  expect(aborted).toEqual([true]);
});

it('客户端断开：中止这条指令', async () => {
  const { post, aborted } = await setup();
  const connection = new AbortController();

  const responding = Promise.resolve(
    post('hold', { author: 'Bob' }, { signal: connection.signal }),
  ).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 20));
  connection.abort();
  await responding;
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(aborted).toEqual([true]);
});
