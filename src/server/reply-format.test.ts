import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import type { Env } from '../shared/config.js';
import { startFakeTelegram } from '../telegram/fake-api.js';
import { parseServerConfig } from './config.js';
import { replyFormatOf } from './settings/runtime.js';
import { readSettingsFile } from './settings/file.js';
import { recordingLogger, testService } from './test-kit.js';
import { startTelegramFrontend } from './telegram.js';

/* 回复的排版说明（ADR-0020）：洛璃服务按会话所在的平台给核心，Telegram 看富文本开关此刻开没开。
   提示词都是测试自己写的假内容，不拿仓库里的文字做断言 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const token = '123456:TEST-token_abc';
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

/** 假的内置提示词（变量照清单写对），人设也是假的 */
const builtin: Record<string, string> = {
  'system.md': '假的人设',
  'message-format.md': '假的消息格式说明',
  'reply-format-markdown-math.md': '假的排版说明：Markdown 与公式',
  'reply-format-markdown.md': '假的排版说明：Markdown',
  'reply-format-plain.md': '假的排版说明：纯文字',
  'conversation.md': '假的当前会话：{{title}}',
  'prior-summary.md': '假的之前的摘要：{{summary}}',
  'cleared.md': '假的清空于 {{time}}',
  'summary.md': '假的摘要指令：{{scope}}，{{maxChars}} 字以内',
  'summary-memory.md': '假的摘要的记忆那一句',
  'summary-scope-idle.md': '假的空闲范围',
  'summary-scope-before.md': '假的范围：{{time}} 之前',
  'summary-scope-recent.md': '假的范围：保留 {{keep}} 条',
  'tool-limit.md': '假的收尾提示',
  'memory.md': '假的记忆，{{count}} 条：\n{{memories}}',
  'memory-off.md': '假的记忆已关闭',
  'memory-curate.md': '假的整理记忆：{{scope}}',
  'memory-digest.md': '假的往事：{{digest}}',
  'memory-merge.md': '假的合并记忆：今天 {{today}}，早于 {{cutoff}}',
  'memory-merge-input.md': '假的合并请求里的记忆：{{digest}}\n{{memories}}',
  'image-caption.md': '假的描述图片',
  'sticker-caption.md': '假的描述贴纸',
  'sticker-emoji.md': '假的贴纸 emoji：{{emoji}}',
  'image-caption-note.md': '假的图片描述的说明',
  'reply-caption-note.md': '假的被回复的图片的说明',
};

/** 照这几节拼出来的 system */
const system = (...sections: string[]) =>
  ['假的人设', '假的消息格式说明', ...sections].join('\n\n');
const math = '假的排版说明：Markdown 与公式';
const markdown = '假的排版说明：Markdown';
const plain = '假的排版说明：纯文字';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await sleep(10);
  }
}

/** 每次回答「好的」，记下收到的 system */
function recordingModel() {
  const systems: string[] = [];
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const first = prompt[0];
      systems.push(first?.role === 'system' ? first.content : '');
      const chunks: StreamPart[] = [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: '好的' },
        { type: 'text-end', id: 't' },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
        },
      ];
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  return { model, systems };
}

/**
 * 装一套，照服务的接法：设置文件和假的内置提示词在临时目录里；设置从环境变量解析；telegram 时接上假的
 * Bot API（群在白名单里，唤醒词 nori，等待合并调到最短）
 */
async function setup({ env = {}, telegram = false }: { env?: Env; telegram?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'luoli-reply-format-'));
  cleanups.push(() => {
    chmodSync(root, 0o700);
    rmSync(root, { recursive: true, force: true });
  });
  const dir = join(root, 'prompts');
  mkdirSync(dir);
  for (const [file, text] of Object.entries(builtin)) writeFileSync(join(dir, file), `${text}\n`);
  const path = join(root, 'settings.json');
  const api = telegram ? await startFakeTelegram() : undefined;
  if (api) cleanups.push(() => api.close());
  const parsed = parseServerConfig(
    {
      LUOLI_BASE_URL: 'https://api.example.com/v1',
      LUOLI_MODEL: 'some-model',
      LUOLI_SETTINGS_FILE: path,
      LUOLI_TELEGRAM_CHATS: String(group.id),
      LUOLI_WAKE_WORDS: 'nori',
      LUOLI_TELEGRAM_WAIT_SECONDS: '1',
      LUOLI_TELEGRAM_MAX_WAIT_SECONDS: '1',
      ...(api ? { LUOLI_TELEGRAM_TOKEN: token, LUOLI_TELEGRAM_API_URL: api.url } : {}),
      ...env,
    },
    { systemUser: () => 'alice', file: readSettingsFile(path) },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const { model, systems } = recordingModel();
  const service = await testService({
    model,
    settings: { current: parsed.settings },
    prompts: { dir, overrideDir: join(root, 'data', 'prompts') },
    ...(parsed.config.telegram ? { telegram: { wakeWords: [] } } : {}),
  });
  if (api && parsed.config.telegram) {
    const frontend = await startTelegramFrontend({
      config: parsed.config.telegram,
      sessions: service.sessions!,
      storage: service.observed,
      logger: recordingLogger().logger,
      live: service.live,
      status: service.status,
      events: service.events,
      pollTimeoutSeconds: 1,
    });
    cleanups.push(() => frontend.stop());
  }
  const json = (method: string, path: string, body: unknown) =>
    service.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  /** 经对话接口发一条（网页或 CLI），把回复读完；返回这次请求的 system */
  const chat = async (body: Record<string, unknown>) => {
    const before = systems.length;
    const response = await json('POST', '/api/chat', body);
    expect(response.status).toBe(200);
    await response.text();
    expect(systems.length).toBe(before + 1);
    return systems.at(-1)!;
  };
  const patch = async (values: Record<string, unknown>) =>
    (await json('PATCH', '/api/settings', { values })).status;
  return { service, api, systems, chat, patch };
}

describe('按平台给', () => {
  it('网页会话是 Markdown，CLI 会话是纯文字；都在格式说明之后', async () => {
    const { chat } = await setup();

    expect(await chat({ text: '一' })).toBe(system(markdown));
    expect(await chat({ platform: 'cli', author: 'Bob', text: '一' })).toBe(system(plain));
  });

  it('别的平台不带：system 里没有这一节', async () => {
    const { service, systems } = await setup();
    const id = await service.storage.createConversation({ platform: 'other', title: '别处' });

    const conversation = await service.sessions!.open(id);
    await conversation.append({ author: { name: 'Alice' }, text: '一' });
    for await (const chunk of conversation.reply()) void chunk;

    expect(systems).toEqual([system('假的当前会话：别处')]);
  });

  it('对照表：Telegram 看富文本开关，网页、CLI 不看，别的平台没有', () => {
    expect(replyFormatOf('telegram', true)).toBe('markdown-math');
    expect(replyFormatOf('telegram', false)).toBe('plain');
    for (const rich of [true, false]) {
      expect(replyFormatOf('web', rich)).toBe('markdown');
      expect(replyFormatOf('cli', rich)).toBe('plain');
      expect(replyFormatOf('other', rich)).toBeUndefined();
    }
  });
});

describe('Telegram 会话', () => {
  // 等待合并最短也是 1 秒，这一条要等三轮，时限放宽
  it('富文本开着是 Markdown 与公式；运行中关掉，下一次回复换成纯文字；再打开换回来', async () => {
    const { api, systems, patch } = await setup({ telegram: true });
    const api_ = api!;
    const send = async (text: string) => {
      const count = api_.delivered.length;
      api_.push({ chat: group, from: alice, text });
      await waitUntil(() => api_.delivered.length === count + 1);
      return systems.at(-1)!;
    };

    expect(await send('nori 一')).toBe(system(math, '假的当前会话：读书会'));

    expect(await patch({ LUOLI_TELEGRAM_RICH: false })).toBe(200);
    expect(await send('nori 二')).toBe(system(plain, '假的当前会话：读书会'));
    expect(api_.delivered.at(-1)?.kind).toBe('plain');

    expect(await patch({ LUOLI_TELEGRAM_RICH: true })).toBe(200);
    expect(await send('nori 三')).toBe(system(math, '假的当前会话：读书会'));
    expect(systems).toHaveLength(3);
  }, 15_000);

  it('启动时富文本就关着：纯文字', async () => {
    const { api, systems } = await setup({ telegram: true, env: { LUOLI_TELEGRAM_RICH: 'off' } });
    const api_ = api!;

    api_.push({ chat: group, from: alice, text: 'nori 在吗' });
    await waitUntil(() => api_.delivered.length === 1);

    expect(systems).toEqual([system(plain, '假的当前会话：读书会')]);
  }, 10_000);
});
