import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat, type StateAdapter } from 'chat';
import { createRedactor, type Logger, type Storage } from '../core/index.js';
import { LuoliTelegramAdapter, sdkLogger } from './adapter.js';
import { arrivalLimitMs, createArrivals } from './arrivals.js';
import type { AvatarHookup } from './avatars.js';
import {
  createTelegramBot,
  type ChatTarget,
  type OpenConversation,
  type RoundNotice,
  type TelegramPluginCommands,
} from './bot.js';
import type { TelegramCommand } from './command.js';
import type { TelegramConfig } from './config.js';
import { fileRequest } from './files.js';
import type { TelegramRaw } from './message.js';
import { createTelegramTransport, type TelegramTimeouts } from './transport.js';

/** 和 Telegram 的连接（洛璃服务的状态里用） */
export type TelegramLink = {
  /** 连得上 Telegram：最近一次拉取更新成功 */
  connected: boolean;
  /** 最近一次拉取更新成功的时间；还没成功过时没有 */
  lastOnlineAt?: Date;
  /** bot 的用户名（不带 @）；还没拿到 bot 的身份（getMe 没成功过）时没有 */
  username?: string;
};

/** 插件的指令变了以后多久没再变就重新登记指令菜单 */
const menuDelayMs = 1000;

/** 启动时登记的指令菜单（setMyCommands）：内置的三条，后面接着插件的指令 */
const menuCommands: ReadonlyArray<{ command: TelegramCommand; description: string }> = [
  { command: 'compact', description: '压缩上下文：之前的对话并成摘要' },
  { command: 'clear', description: '清空上下文：忘掉之前的对话，不能撤销' },
  { command: 'usage', description: '查看上下文的占用情况' },
];

/**
 * 启动 Telegram 前端：Chat SDK 轮询收消息（平台状态放内存），每条消息交给 bot 处理。
 * 会话对象由 open 提供（洛璃服务里是会话管理）。
 * 返回 stop()：停止轮询（排在攒着的相册后面、还没处理的更新先处理完，不再等那些相册）、收尾进行中的
 * 回复，再对各会话对象调 close()。数据库由调用方关闭；
 * link()：此刻和 Telegram 的连接
 */
export async function startTelegram({
  config,
  open,
  storage,
  logger,
  pollTimeoutSeconds = 30,
  typingIntervalMs,
  now,
  state = createMemoryState(),
  onRound,
  onConnectionChange,
  arrivalLimit = arrivalLimitMs,
  timeouts,
  avatars,
  commands,
  menuDelay = menuDelayMs,
}: {
  config: TelegramConfig;
  /** 按会话 id 取核心的会话对象，见 createTelegramBot */
  open: OpenConversation;
  /** 找会话、建会话、改标题、编辑消息用 */
  storage: Storage;
  logger: Logger;
  /** getUpdates 的长轮询时长（秒）；测试里调小 */
  pollTimeoutSeconds?: number;
  typingIntervalMs?: number;
  /** 量回复用时的时钟，见 createTelegramBot；测试里换成可控的 */
  now?: () => number;
  /** Chat SDK 的平台状态（去重、轮询进度等），默认放内存；测试里可以换成记录调用的 */
  state?: StateAdapter;
  /** 一轮回复里的等待合并、回复中又被触发、这一轮结束，见 RoundNotice */
  onRound?: (notice: RoundNotice) => void;
  /** 连上、断开 Telegram 时调用（启动期间第一次连上也算），读 link() 得到此刻的连接 */
  onConnectionChange?: () => void;
  /** 在路上的更新从收到算起最多算多久（毫秒，见 arrivals.ts）；测试里调小 */
  arrivalLimit?: number;
  /** 到 Telegram 的各种请求的时限（见 transport.ts），没给的照默认；测试里调小 */
  timeouts?: Partial<TelegramTimeouts>;
  /**
   * 头像（面板用，见 avatars.ts）：接上核心服务，交出去经 Bot API 取一次的办法，拿回报告见到了谁的函数。
   * 没有时（关着网页服务）不取
   */
  avatars?: AvatarHookup;
  /**
   * 插件的指令（ADR-0030）：bot 认它们（见 parsePluginCommand），指令菜单里接在内置的三条后面；变了以后调返回的
   * commandsChanged() 重新登记菜单
   */
  commands?: TelegramPluginCommands & {
    list(): ReadonlyArray<{ name: string; description: string }>;
  };
  /** 插件的指令变了以后多久没再变就重新登记指令菜单（毫秒）；测试里调小 */
  menuDelay?: number;
}) {
  // 在路上的更新（ADR-0020）：适配器照先后处理，bot 等触发者在路上的消息
  const arrivals = createArrivals({
    limitMs: arrivalLimit,
    // 后到的更新等轮询攒着的相册等满了上限
    onTimeout: ({ chatId, waitedMs }) =>
      logger.warn({ chatId, waitedMs }, 'telegram.order_timeout'),
  });
  const adapter = new LuoliTelegramAdapter(
    {
      botToken: config.token,
      apiUrl: config.apiUrl,
      mode: 'polling',
      longPolling: { timeout: pollTimeoutSeconds },
      // 显式给出，免得适配器去读 TELEGRAM_* 环境变量：白名单由前端自己判断
      allowedUserIds: [],
      mentionOnReply: false,
      logger: sdkLogger(logger, 'telegram'),
    },
    // 到 Telegram 的请求走自己的连接池：只用 HTTP/1.1，按种类给时限（见 transport.ts）
    { arrivals, transport: createTelegramTransport(timeouts) },
  );
  adapter.onConnectionChange = onConnectionChange && (() => onConnectionChange());
  const chat = new Chat({
    // 只是占位：适配器启动时用 getMe 拿到真正的用户名
    userName: 'bot',
    adapters: { telegram: adapter },
    state,
    // 不加锁、不排队：每条消息都要记录，回复中的状态由前端自己管
    concurrency: 'concurrent',
    logger: sdkLogger(logger),
  });

  const threadId = ({ chatId, messageThreadId }: ChatTarget) =>
    adapter.encodeThreadId({ chatId: String(chatId), messageThreadId });
  // bot 的用户名（不带 @）：拿到 bot 的身份（getMe 成功过）之前 userName 是占位的 bot，不算
  const username = () => (adapter.botUserId ? adapter.userName : undefined);
  const bot = createTelegramBot({
    storage,
    open,
    sender: {
      typing: (target) => adapter.startTyping(threadId(target)),
      // 传字符串：适配器按纯文本发普通消息，不转 Markdown，也不自己试富文本。带格式标记（尾部的
      // 斜体，压缩、清空提示的格式）的另走 postTextMessage：文字原样发出，offset 才对得上
      send: async (target, text, replyTo, entities) => {
        const quoted = replyTo === undefined ? undefined : String(replyTo);
        if (entities) return adapter.postTextMessage(threadId(target), text, entities, quoted);
        const sent =
          quoted === undefined
            ? await adapter.postMessage(threadId(target), text)
            : await adapter.reply(threadId(target), quoted, text);
        return sent.raw.message_id;
      },
      sendRich: (target, message, replyTo) =>
        adapter.postRichMessage(
          threadId(target),
          message,
          replyTo === undefined ? undefined : String(replyTo),
        ),
      // 发文件（ADR-0024）：一律 multipart 上传字节，方法和字段见 files.ts 的 fileRequest
      sendFiles: (target, files, { caption, replyTo, signal }) =>
        adapter.postFiles(threadId(target), fileRequest(files, caption), {
          ...(replyTo === undefined ? {} : { replyTo: String(replyTo) }),
          ...(signal ? { signal } : {}),
        }),
      editText: (chatId, messageId, text) => adapter.editText(chatId, messageId, text),
      remove: (chatId, messageId) => adapter.deleteOwn(chatId, messageId),
      chatAction: (target, action) =>
        action === 'typing'
          ? adapter.startTyping(threadId(target))
          : adapter.chatAction(threadId(target), action),
    },
    download: (fileId) => adapter.download(fileId),
    albumOf: (raw) => adapter.takeAlbum(raw),
    inFlight: arrivals,
    logger,
    bot: () => ({ id: adapter.botUserId, username: username() }),
    // 十样设置运行中能改（ADR-0016）：用到时现取
    settings: config.settings,
    now,
    typingIntervalMs,
    onRound,
    // 底层错误的说法截短之前先抹掉 token（见 failure.ts）
    redact: createRedactor([config.token]),
    ...(avatars ? { avatars: avatars((subject) => adapter.fetchAvatar(subject)) } : {}),
    ...(commands ? { commands } : {}),
  });

  // 不订阅任何线程：私聊进 onDirectMessage，@bot 进 onNewMention，其余进不带模式的
  // onNewMessage，每条消息恰好到其中一个。/命令 由适配器单独派发（开头是 bot_command 实体、没有
  // @ 或 @ 的是本 bot 时只走 onSlashCommand，不再进上面三个），同样交给 handle：/compact、/clear
  // 由 bot 认成指令（插件的指令也由 bot 认，见 parsePluginCommand），其余照普通消息处理
  const handle = (raw: unknown) => bot.handle(raw as TelegramRaw);
  chat.onDirectMessage((_thread, message) => handle(message.raw));
  chat.onNewMention((_thread, message) => handle(message.raw));
  chat.onNewMessage((_thread, message) => handle(message.raw));
  chat.onSlashCommand((event) => handle(event.raw));

  await chat.initialize();
  // 设置改了时现取一次（看得到富文本由关改成开）；停下时取消
  const unwatch = config.watch?.(() => bot.settingsChanged());
  const { chats, users } = config.settings();
  logger.info(
    { botUserId: adapter.botUserId, chats: chats.size, users: users.size },
    'telegram.start',
  );
  // 登记指令菜单：启动时一次，不拖住启动；失败（网络、token）只记日志，不重试。插件的指令接在内置的后面（说明压成
  // 一行、最多 256 个字符，最多 100 条，Telegram 的上限）；插件的指令变了，menuDelay 内没再变就再登记一次（和上次
  // 登记成了的一样时不登记）。一次一次排着登记，后变的后登记
  const menu = () =>
    [
      ...menuCommands,
      ...(commands?.list() ?? []).map(({ name, description }) => ({
        command: name,
        description: [...description.replace(/\s+/g, ' ').trim()].slice(0, 256).join(''),
      })),
    ].slice(0, 100);
  let registered: string | undefined;
  const registerMenu = async (): Promise<void> => {
    const list = menu();
    const key = JSON.stringify(list);
    if (key === registered) return;
    try {
      await adapter.setCommands(list);
      registered = key;
      logger.info({ commands: list.length }, 'telegram.commands_registered');
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'telegram.commands_failed',
      );
    }
  };
  let menuChain = registerMenu();
  const commandsRegistered = menuChain;
  let menuTimer: NodeJS.Timeout | undefined;
  let stopped = false;
  // 离线积压（含相册）处理完之后，再打开其余的已知会话补做空闲切段。积压里的会话在收到消息时
  // 已经打开，按消息之间的间隔判断；先补做的话会按「距今」在停机前最后一条与积压之间多切一段
  const caughtUp = adapter.caughtUp
    .then(() => bot.openKnown())
    .then((opened) => logger.info({ opened }, 'telegram.caught_up'))
    .catch((error: unknown) => {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'telegram.catch_up_failed',
      );
    });

  return {
    bot,
    adapter,
    /** 离线积压处理完、其余会话也已打开（测试用） */
    caughtUp,
    /** 启动时的那次指令菜单登记完（成功或失败都算，测试用） */
    commandsRegistered,
    /** 插件的指令变了：menuDelay 内没再变就重新登记指令菜单 */
    commandsChanged(): void {
      if (stopped) return;
      clearTimeout(menuTimer);
      menuTimer = setTimeout(() => {
        menuTimer = undefined;
        menuChain = menuChain.then(registerMenu);
      }, menuDelay);
    },
    /** 排着的指令菜单登记都做完（测试用） */
    menuSettled: () => menuChain,
    link(): TelegramLink {
      return {
        connected: adapter.connected,
        lastOnlineAt: adapter.lastPolledAt,
        username: username(),
      };
    },
    async stop(): Promise<void> {
      unwatch?.();
      stopped = true;
      clearTimeout(menuTimer);
      await chat.shutdown();
      await bot.close();
      // 回复都收尾了：关掉连接池（还在路上的，如登记指令菜单，以出错结束）
      await adapter.transport.close();
      logger.info({}, 'telegram.stop');
    },
  };
}
