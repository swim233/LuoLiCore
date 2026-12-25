import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import { closeAll } from '../net/test-server.js';
import { fakeBot, startFakeTelegram } from '../telegram/fake-api.js';
import { testToken } from '../telegram/test-kit.js';
import { createHistoryIndex } from './history/indexer.js';
import { openSearchDb } from './history/search-db.js';
import type { CoreAccess, TelegramAccess } from './plugin-host/core-modules.js';
import { trialPlugins } from './plugin-host/trial.js';
import { telegramSettings } from './settings/runtime.js';
import { startTelegramFrontend } from './telegram.js';
import {
  fakeClock,
  recordingLogger,
  testConfig,
  testPluginDeps,
  testPlugins,
  testService,
  testStorage,
  waitUntil,
} from './test-kit.js';
import { outputsOf, scripted, textOf } from './worker/test-workers.js';

// 管理 Telegram 的操作（ADR-0048）的测试共用的，整条链：真的插件经真的宿主装上，消息、点击从本地假的 Bot API 收，经真的
// 前端、会话管理、任务服务，模型是 mock。时间是假时钟，照上海的时区

const cleanups: Array<() => unknown> = [];

/** 在测试文件的开头调用一次：时区换成上海，每条用例以后收掉装的 */
export function useTelegramOps(): void {
  let originalTz: string | undefined;
  beforeAll(() => {
    originalTz = process.env.TZ;
    process.env.TZ = 'Asia/Shanghai';
  });
  afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    await closeAll();
  });
}

export const group: TelegramChat = { id: -1001234567890, type: 'supergroup', title: '读书会' };
/** 普通群；id 碰巧以 -100 开头 */
export const basic: TelegramChat = { id: -1002345, type: 'group', title: '小群' };
export const user = (id: number, first_name: string): TelegramUser => ({
  id,
  is_bot: false,
  first_name,
});
export const alice = user(11, 'Alice');
export const bob = user(22, 'Bob');
export const zhang = user(123456, '张三');

export const minute = 60_000;
/** 上海 2026-12-24 19:15 */
export const start = '2026-12-24T11:15:00.000Z';
export const askedText =
  '已发送确认按钮，5 分钟内有效。点击「确认」后才会执行，结果以事件告知。无需复述操作内容。';
export const invalid = '此确认已失效';
export const denied = '没有足够的权限这么做';

const adminMethods = ['banChatMember', 'unbanChatMember', 'restrictChatMember', 'deleteMessages'];

/**
 * 装一套。owner 是 alice（11），她在两个群里都是能封禁、禁言、删除消息的管理员，张三、Bob 是成员。main 是她依次怎么回；
 * history 时能检索历史消息；给了 backup 时另有一家备用的模型来源，照它回
 */
export async function setup(
  main: Parameters<typeof scripted>[0]['main'] = [],
  {
    env = {},
    workers = {},
    history = false,
    backup,
  }: {
    env?: Record<string, string>;
    workers?: Parameters<typeof scripted>[0]['workers'];
    history?: boolean;
    backup?: ReturnType<typeof scripted>;
  } = {},
) {
  const clock = fakeClock(start);
  const fullEnv = {
    LUOLI_TELEGRAM_CHATS: `${group.id},${basic.id}`,
    LUOLI_TELEGRAM_USERS: '11',
    LUOLI_TELEGRAM_OWNER: '11',
    ...env,
  };
  const { logger, entries } = recordingLogger();

  let ready!: (access: CoreAccess) => void;
  const core = new Promise<CoreAccess>((resolve) => (ready = resolve));
  const front: { bot?: TelegramAccess } = {};
  const trial = await trialPlugins({
    dirs: [fileURLToPath(new URL('../../plugins/telegram/', import.meta.url))],
    env: fullEnv,
    logger,
    core,
    telegram: () => front.bot,
  });
  cleanups.push(() => trial.dispose());

  const dir = mkdtempSync(join(tmpdir(), 'luoli-members-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const prepared = testPlugins(trial.plugins());
  const parsed = testConfig({ dir, env: fullEnv, pluginSettings: prepared.settings });
  const model = scripted({ main, workers });
  const deps = testPluginDeps();
  const storage = testStorage();
  const index = history
    ? createHistoryIndex({ db: openSearchDb(join(dir, 'search.db')), storage, logger })
    : undefined;
  cleanups.push(() => index?.close());
  const service = await testService({
    model,
    storage,
    ...(index ? { history: { index } } : {}),
    ...(backup
      ? {
          sources: {
            sources: [
              { id: 'main', name: '主网关', model },
              { id: 'backup', name: '备用', model: backup },
            ],
          },
        }
      : {}),
    settings: { current: parsed.settings, startup: parsed.startup },
    plugins: { prepared, env: parsed.env, ...deps },
    sendFiles: { requester: deps.requester },
    clock,
    now: () => clock.now(),
  });
  const tasks = service.tasks!;
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => tasks.stop());
  cleanups.push(() => {
    service.workers!.close();
    return service.workers!.settled();
  });
  ready({ storage: service.observed, tasks, memories: service.memories });

  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  api.useClock(() => clock.now().getTime());
  for (const chat of [group, basic]) {
    api.setMember(chat.id, fakeBot, 'administrator', {
      can_restrict_members: true,
      can_delete_messages: true,
    });
    api.setMember(chat.id, alice, 'member');
    api.setMember(chat.id, bob, 'member');
    api.setMember(chat.id, zhang, 'member');
  }

  const connect = async () => {
    const telegram = await startTelegramFrontend({
      config: {
        token: testToken,
        apiUrl: api.url,
        // 和插件宿主看的是同一份设置
        settings: () => ({ ...telegramSettings(trial.settings)(), waitMs: 30, maxWaitMs: 300 }),
      },
      redact: service.secrets.redact,
      sessions: service.sessions!,
      storage: service.observed,
      logger,
      live: service.live,
      status: service.status,
      events: service.events,
      tasks,
      deliveries: service.deliveries,
      pollTimeoutSeconds: 1,
      confirmClock: {
        now: () => clock.now().getTime() + ahead,
        later: (fn, ms) => {
          const timer = clock.setTimeout(fn, ms);
          return () => clock.clearTimeout(timer);
        },
      },
    });
    let stopped: Promise<void> | undefined;
    const stop = () => (stopped ??= telegram.stop());
    cleanups.push(stop);
    front.bot = telegram.bot;
    await telegram.caughtUp;
    return { telegram, stop };
  };
  // 确认按钮的时钟比计时器快多少（计时器没有按时响，如电脑睡过）
  let ahead = 0;
  let connected = await connect();

  const messages = async (chat = group) => {
    const id = (await service.storage.findConversation('telegram', String(chat.id)))?.id;
    return id === undefined ? [] : (await service.storage.openConversation(id)).list();
  };
  /** 她各次工具调用拿到的字，按先后 */
  const outputs = async (chat = group) =>
    (await messages(chat)).filter(({ role }) => role === 'assistant').flatMap(outputsOf);
  /** 写进会话的事件 */
  const events = async (chat = group) =>
    (await messages(chat)).filter(({ metadata }) => metadata?.event).map(textOf);
  const update = async (values: Record<string, unknown>) => {
    expect((await trial.settings.update(values)).ok).toBe(true);
    await trial.host.settled();
  };

  return {
    api,
    clock,
    model,
    service,
    logs: entries,
    messages,
    outputs,
    events,
    update,
    idle: () => connected.telegram.bot.idle(),
    closeConfirmations: () => connected.telegram.closeConfirmations(),
    /** 检索历史的索引写好了 */
    indexed: () => index?.settled(),
    stop: () => connected.stop(),
    oversleep: (ms: number) => (ahead = ms),
    /** 停下前端再起一个（当作核心服务重启过：内存里的都没有了） */
    async restart() {
      await connected.stop();
      connected = await connect();
    },
    /** 向 Telegram 发出的管理的请求 */
    admin: () =>
      api.calls
        .filter(({ method }) => adminMethods.includes(method))
        .map(({ method, body }) => ({ method, ...body })),
    /** 和管理有关的全部请求：查身份、查群、管理、发带按钮的消息 */
    related: () =>
      api.calls.filter(
        ({ method, body }) =>
          [...adminMethods, 'getChatMember', 'getChat'].includes(method) || 'reply_markup' in body,
      ),
    /** 发出过的确认消息（没有按钮了的看 api.edits） */
    asked: () => api.delivered.filter(({ buttons }) => buttons),
  };
}
export type Setup = Awaited<ReturnType<typeof setup>>;

export type Push = Partial<Parameters<Setup['api']['push']>[0]>;
/** 群里来了这几条消息（同一批），等她的这一轮回复结束。没写的是 alice 在 group 里 @ 她 */
export async function chat(s: Setup, ...messages: Push[]): Promise<number[]> {
  const before = s.model.doStreamCalls.length;
  const ids = s.api.push(
    ...(messages.length > 0 ? messages : [{}]).map((message) => ({
      chat: group,
      from: alice,
      text: 'nori 把张三封了',
      ...message,
    })),
  );
  await waitUntil(() => s.model.doStreamCalls.length > before);
  await s.idle();
  return ids;
}

/** 该发的请求都发出去了：点击以后要做的事在应答的同时就开始，留一点时间让不该有的也冒出来 */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

/** 群里发出了一条确认消息以后，点它、看它要的几样 */
export function confirming(
  s: Setup,
  { chat: { id: chatId } = group }: { chat?: TelegramChat } = {},
) {
  const { messageId } = s.asked().at(-1)!;
  return {
    messageId,
    click: (label: '确认' | '取消', from = alice) => s.api.click(from, chatId, messageId, label),
    /** 要被封禁的人用改过的客户端对一条消息送一次点击，数据随便填 */
    forge: (target: number, data: string) => s.api.click(zhang, chatId, target, { data }),
    /** 确认消息的按钮真的带着的数据 */
    data(label: '确认' | '取消') {
      const markup = s.api.calls.findLast(({ body }) => 'reply_markup' in body)!.body.reply_markup;
      const { inline_keyboard: rows } = markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
      };
      return rows.flat().find(({ text }) => text === label)!.callback_data;
    },
    /** 等 count 次点击都应答了，和它们引起的事做完 */
    async answered(count = 1) {
      await waitUntil(() => s.api.answers.length === count);
      await settle();
    },
    shown: () => s.api.delivered.find((entry) => entry.messageId === messageId)!,
  };
}
