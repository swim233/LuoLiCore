import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  type Captioner,
  type Conversation,
  type FileStore,
  type InstalledTool,
  type Logger,
  type Storage,
} from '../core/index.js';
import { fixedSettings } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { startTelegram } from './app.js';
import type { Clock } from './arrivals.js';
import type { BotConversation } from './bot.js';
import type { TelegramConfig, TelegramSettings } from './config.js';
import { startFakeTelegram, type FakeTelegram } from './fake-api.js';

// Telegram 前端的测试共用的东西：经本地假的 Bot API 启动前端、设置、模型、日志、等条件成立、读历史

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

/** 测试用的 bot token */
export const testToken = '123456:TEST-token_abc';

/**
 * 测试用的 Telegram 设置：每一项都有，overrides 里给的盖过默认。默认白名单是空的，owner 是 11（各份测试里的
 * alice），唤醒词 nori，富文本、尾部开着，等待合并调小
 */
export function testTelegramSettings(overrides: Partial<TelegramSettings> = {}): TelegramSettings {
  return {
    chats: new Set(),
    users: new Set(),
    owner: '11',
    wakeWords: ['nori'],
    staleMs: 60 * 60_000,
    rich: true,
    usage: true,
    waitMs: 50,
    maxWaitMs: 500,
    ...overrides,
  };
}

/** 记下的一行日志 */
export type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

/** 把每一行日志记进 entries 的 logger；onEntry 给了时每记一行另调它 */
export function recordingLogger(onEntry?: (entry: LogEntry) => void): {
  logger: Logger;
  entries: LogEntry[];
} {
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) => {
    const entry = { level, msg, fields: fields as Record<string, unknown> };
    entries.push(entry);
    onEntry?.(entry);
  };
  return {
    logger: { info: record('info'), warn: record('warn'), error: record('error') },
    entries,
  };
}

/**
 * 依次回复这些文字（每次回复输入、输出各 1 个 token）；Error 表示请求失败；带 gate 的等它放行才输出。
 * 脚本用完以后回「（没有更多脚本）」
 */
export function replying(
  ...turns: Array<string | Error | { text: string; gate: Promise<void> }>
): MockLanguageModelV4 {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const turn = turns[call++] ?? '（没有更多脚本）';
      if (turn instanceof Error) throw turn;
      const { text, gate } = typeof turn === 'string' ? { text: turn, gate: undefined } : turn;
      await gate;
      const parts: StreamPart[] = [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: text },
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
      return { stream: simulateReadableStream({ chunks: parts }) };
    },
  });
}

/** 假时钟：advance 拨过去，到点的计时依次调用（期间新排的、也到点了的照样调用） */
export function fakeClock(start = 1_000_000) {
  let now = start;
  let timers: Array<{ at: number; fn: () => void }> = [];
  const clock: Clock = {
    now: () => now,
    later(fn, ms) {
      const timer = { at: now + ms, fn };
      timers.push(timer);
      return () => {
        timers = timers.filter((other) => other !== timer);
      };
    },
  };
  return {
    clock,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((timer) => timer !== next);
        now = next.at;
        next.fn();
      }
      now = end;
    },
    /** 最近的计时还有多久（毫秒）；没有排着的时没有 */
    get next(): number | undefined {
      return timers.length > 0 ? Math.min(...timers.map(({ at }) => at)) - now : undefined;
    },
    /** 还排着的计时 */
    get timers() {
      return timers.length;
    },
  };
}

/** 每 10 毫秒看一次 check，成立了就返回；过了 timeoutMs 还不成立就抛错 */
export async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** 一个聊天的会话里的消息：谁说的、正文；还没有会话时是空的 */
export async function historyOf(storage: Storage, chatId: number) {
  const info = await storage.findConversation('telegram', String(chatId));
  if (!info) return [];
  const store = await storage.openConversation(info.id);
  return (await store.list()).map((message) => ({
    role: message.role,
    text: message.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''),
  }));
}

type StartOptions = Parameters<typeof startTelegram>[0];

/**
 * 经本地假的 Bot API 启动 Telegram 前端（真的适配器、真的 bot）。会话由 createConversation 现建：模型是 model，
 * 不重试，提示词是测试用的，带上 tools、captions（给了的话）；wrap 给了时交给前端的是它包过的会话对象。
 * 图片下载失败时默认只试一次，后台一分钟以后才接着试（downloadTiming）。settings 是运行中的设置：测试改它的字段就是改设置。backlog 在启动前往假接口里放更新（相当于停机期间积压的）；
 * 别的选项原样交给 startTelegram。
 * 返回的 stop() 停下前端（只停一次）；close() 停下前端、再关掉假接口，由调用方在测试结束时调
 */
export async function startTestTelegram(
  model: MockLanguageModelV4,
  {
    settings,
    logger,
    storage = createMemoryStorage(),
    fileStore = createMemoryFileStore(),
    tools,
    captions,
    wrap,
    backlog,
    watch,
    downloadTiming = { waitMs: 60_000 },
    redact = (text) => text,
    ...options
  }: {
    settings: TelegramSettings;
    logger: Logger;
    storage?: Storage;
    fileStore?: FileStore;
    tools?: InstalledTool[];
    captions?: Captioner;
    wrap?: (conversation: Conversation) => BotConversation;
    backlog?: (api: FakeTelegram) => void;
    watch?: TelegramConfig['watch'];
  } & Omit<StartOptions, 'config' | 'open' | 'storage' | 'logger' | 'redact'> &
    Partial<Pick<StartOptions, 'redact'>>,
) {
  const api = await startFakeTelegram();
  backlog?.(api);
  let app: Awaited<ReturnType<typeof startTelegram>>;
  try {
    app = await startTelegram({
      config: {
        token: testToken,
        apiUrl: api.url,
        settings: () => settings,
        ...(watch ? { watch } : {}),
      },
      // 核心服务里由会话管理提供；这里直接建
      open: async (conversationId, { checkIdleOnCreate }) => {
        const conversation = createConversation({
          settings: fixedSettings({ model, maxRetries: 0 }),
          prompts: testPrompts('你是测试助手'),
          store: await storage.openConversation(conversationId),
          fileStore,
          logger,
          conversationId,
          checkIdleOnCreate,
          ...(tools ? { tools } : {}),
          ...(captions ? { captions } : {}),
        });
        return wrap ? wrap(conversation) : conversation;
      },
      storage,
      fileStore,
      logger,
      downloadTiming,
      redact,
      pollTimeoutSeconds: 1,
      ...options,
    });
  } catch (error) {
    await api.close();
    throw error;
  }
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await app.stop();
  };
  const close = async () => {
    await stop();
    await api.close();
  };
  return { api, app, stop, close };
}
