import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat, type StateAdapter } from 'chat';
import { createRedactor, type FileStore, type Logger, type Storage } from '../core/index.js';
import { LuoliTelegramAdapter, sdkLogger } from './adapter.js';
import { albumLimitMs, arrivalLimitMs, createArrivals, type Clock } from './arrivals.js';
import type { AvatarHookup, AvatarReport } from './avatars.js';
import {
  createTelegramBot,
  type ChatTarget,
  type OpenConversation,
  type RoundNotice,
  type TelegramPluginCommands,
} from './bot.js';
import type { TelegramConfig } from './config.js';
import type { ConfirmApi, ConfirmDeps } from './confirm.js';
import { contactEvents, type ContactReport } from './contacts.js';
import { fileRequest } from './files.js';
import type { DownloadHealth, DownloadTiming } from './images.js';
import { createLateImages } from './late-images.js';
import { createMembers } from './members.js';
import { createMessages } from './messages.js';
import { createCommandMenus, type MenuPluginCommand, type MenuTiming } from './menu.js';
import type { TelegramRaw } from './message.js';
import { untilConnected, type StartRetry } from './start.js';
import { openTelegramDb, type TelegramDb } from './telegram-db.js';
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

/**
 * 启动 Telegram 前端：Chat SDK 轮询收消息（平台状态放内存），每条消息交给 bot 处理。
 * 会话对象由 open 提供（洛璃服务里是会话管理）。
 * 连不上时在里面一直重试（见 start.ts），连上了才返回；Telegram 说 token 不对、signal 中止了时抛出，什么都不留下。
 * 返回 stop()：停止轮询（排在攒着的相册后面、还没处理的更新先处理完，不再等那些相册）、收尾进行中的
 * 回复，再对各会话对象调 close()。数据库由调用方关闭；
 * link()：此刻和 Telegram 的连接
 */
export async function startTelegram({
  config,
  open,
  storage,
  db = openTelegramDb(':memory:'),
  fileStore,
  logger,
  pollTimeoutSeconds = 30,
  typingIntervalMs,
  now,
  state = createMemoryState(),
  onRound,
  onConnectionChange,
  arrivalLimit = arrivalLimitMs,
  albumLimit = albumLimitMs,
  downloadTiming,
  lateClock,
  confirmClock,
  timeouts,
  avatars,
  contacts,
  commands,
  menuTiming,
  signal,
  onStartRetry,
  startPause,
  redact: redactAll,
}: {
  config: TelegramConfig;
  /** 按会话 id 取核心的会话对象，见 createTelegramBot */
  open: OpenConversation;
  /** 找会话、建会话、改标题、编辑消息用 */
  storage: Storage;
  /** 没下载到、等着补的图和存过的贴纸（见 telegram-db.ts），默认放内存。停下以后由调用方关掉 */
  db?: TelegramDb;
  /** 取存过的贴纸；没有时每次都下载 */
  fileStore?: Pick<FileStore, 'read'>;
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
  /** 相册最多等多久来确认收齐了（毫秒，见 arrivals.ts）；测试里调小 */
  albumLimit?: number;
  /** 下载图片时怎么试，没给的照默认（见 images.ts）；测试里调小 */
  downloadTiming?: Partial<DownloadTiming>;
  /** 后台补图用的时钟；测试里换成假的 */
  lateClock?: Clock;
  /** 确认按钮用的时钟（见 confirm.ts）；测试里换成假的 */
  confirmClock?: Clock;
  /** 到 Telegram 的各种请求的时限（见 transport.ts），没给的照默认；测试里调小 */
  timeouts?: Partial<TelegramTimeouts>;
  /**
   * 头像（面板用，见 avatars.ts）：接上核心服务，交出去经 Bot API 取一次的办法，拿回报告见到了谁的函数。
   * 没有时（关着网页服务）不取
   */
  avatars?: AvatarHookup;
  /**
   * 白名单外的人和群（面板用，见 contacts.ts）：收到更新时报告给核心服务。没有时（关着网页服务）不报告
   */
  contacts?: ContactReport;
  /**
   * 插件的指令（ADR-0030）：bot 认它们（见 parsePluginCommand），指令菜单里接在内置的后面；变了以后调返回的
   * commandsChanged() 重新登记菜单
   */
  commands?: TelegramPluginCommands & { list(): readonly MenuPluginCommand[] };
  /** 登记指令菜单时的几个等待时间（见 menu.ts），没给的照默认；测试里调小 */
  menuTiming?: Partial<MenuTiming>;
  /** 还没连上时中止：不再重试，进行中的请求马上放弃。连上以后不管它，用返回的 stop() */
  signal?: AbortSignal;
  /** 启动时每一次没连上 */
  onStartRetry?: (retry: StartRetry) => void;
  /** 重试之前怎么等；测试里换成可控的 */
  startPause?: (ms: number, signal: AbortSignal | undefined) => Promise<unknown>;
  /**
   * 抹掉此刻知道的全部秘密（API key、附加请求头、地址里的密码等）：回复失败的原因会发到 Telegram 上，里面有对方写的说明。
   * bot token 在这里另外再抹一遍
   */
  redact: (text: string) => string;
}) {
  // 在路上的更新（ADR-0020）：适配器照先后处理，bot 等触发者在路上的消息
  const arrivals = createArrivals({
    limitMs: arrivalLimit,
    albumMs: albumLimit,
    // 后到的更新等轮询攒着的相册等满了上限
    onTimeout: ({ chatId, waitedMs }) =>
      logger.warn({ chatId, waitedMs }, 'telegram.order_timeout'),
  });
  const redactToken = createRedactor([config.token]);
  const redact = (text: string) => redactToken(redactAll(text));
  let startAttempts = 0;
  let reportAvatar: AvatarReport | undefined;
  const adapter = new LuoliTelegramAdapter(
    {
      botToken: config.token,
      apiUrl: config.apiUrl,
      mode: 'polling',
      // 每次都写明要哪几种：不写时 Telegram 沿用这个 token 上一次写过的，可能是别的程序写的。my_chat_member 是
      // contacts.ts 读的，别的是适配器会处理的（4.43.0 的 processUpdate）；漏了一种，那种更新就收不到，也不会报错
      longPolling: {
        timeout: pollTimeoutSeconds,
        allowedUpdates: [
          'message',
          'edited_message',
          'channel_post',
          'edited_channel_post',
          'my_chat_member',
          'callback_query',
        ],
      },
      // 显式给出，免得适配器去读 TELEGRAM_* 环境变量：白名单由前端自己判断
      allowedUserIds: [],
      mentionOnReply: false,
      logger: sdkLogger(logger, 'telegram'),
    },
    {
      arrivals,
      // 到 Telegram 的请求走自己的连接池：只用 HTTP/1.1，按种类给时限（见 transport.ts）
      transport: createTelegramTransport(timeouts),
      async start(attempt) {
        startAttempts = await untilConnected(() => attempt(signal), {
          signal,
          logger,
          redact,
          onRetry: onStartRetry,
          pause: startPause,
        });
        // 连上以后才接：没连上时面板要取的头像都会取失败、记下来
        reportAvatar = avatars?.((subject) => adapter.fetchAvatar(subject));
      },
    },
  );
  // 记下消息时没下载到的图，在后台接着试
  const download = (fileId: string, signal: AbortSignal) => adapter.download(fileId, signal);
  const downloadHealth: DownloadHealth = {};
  const lateImages = createLateImages({
    db,
    storage,
    ...(fileStore ? { fileStore } : {}),
    open,
    download,
    health: downloadHealth,
    settings: config.settings,
    connected: () => adapter.connected,
    logger,
    ...(lateClock ? { clock: lateClock } : {}),
    ...(downloadTiming ? { timing: downloadTiming } : {}),
  });
  adapter.onConnectionChange = () => {
    lateImages.connectionChanged();
    onConnectionChange?.();
  };
  adapter.onUpdates =
    contacts &&
    ((updates) =>
      contacts(contactEvents(updates, { ...config.settings(), botId: adapter.botUserId })));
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
      sendNotice: (target, text, replyTo) =>
        adapter.postTextMessage(
          threadId(target),
          text,
          undefined,
          replyTo === undefined ? undefined : String(replyTo),
          { linkPreview: false },
        ),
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
    download,
    downloadHealth,
    ...(downloadTiming ? { downloadTiming } : {}),
    lateImages,
    albumOf: (raw) => adapter.takeAlbum(raw),
    inFlight: arrivals,
    logger,
    bot: () => ({ id: adapter.botUserId, username: username() }),
    // 设置运行中能改（ADR-0016）：用到时现取
    settings: config.settings,
    now,
    typingIntervalMs,
    onRound,
    redact,
    ...(avatars ? { avatars: (subject, change) => reportAvatar?.(subject, change) } : {}),
    ...(commands ? { commands } : {}),
  });

  // 管理成员、删除消息和执行之前的确认按钮（ADR-0048）
  const confirmApi: ConfirmApi = {
    ask: (target, text, buttons, replyTo) =>
      adapter.postTextMessage(
        threadId(target),
        text,
        undefined,
        replyTo === undefined ? undefined : String(replyTo),
        { linkPreview: false, buttons },
      ),
    editText: (chatId, messageId, text) => adapter.editText(chatId, messageId, text),
    answer: (queryId, text) => adapter.answerCallback(queryId, text),
  };
  const confirmDeps: ConfirmDeps = {
    inReply: bot.inReply,
    botId: () => adapter.botUserId,
    settings: config.settings,
    logger,
    redact,
    ...(confirmClock ? { clock: confirmClock } : {}),
  };
  const member = (chatId: string, uid: string) => adapter.chatMember(chatId, uid);
  const members = createMembers({
    ...confirmDeps,
    api: {
      ...confirmApi,
      member,
      ban: (chatId, uid, until) => adapter.banMember(chatId, uid, until),
      unban: (chatId, uid) => adapter.unbanMember(chatId, uid),
      restrict: (chatId, uid, permissions, until) =>
        adapter.restrictMember(chatId, uid, permissions, until),
    },
  });
  const messages = createMessages({
    ...confirmDeps,
    api: {
      ...confirmApi,
      member,
      chat: (chatId) => adapter.chatInfo(chatId),
      deleteMessages: (chatId, ids) => adapter.deleteMessages(chatId, ids),
    },
    storage,
    botName: () => adapter.botName,
    unseen: bot.unseen,
    onDeleted: bot.deleted,
  });
  // 认不出是谁的按钮也交给 members：应答一下，不然对方的按钮一直转圈
  adapter.onCallbackQuery = (query) => (messages.owns(query) ? messages : members).clicked(query);
  const closeConfirmations = async () => {
    await Promise.all([members.close(), messages.close()]);
  };

  // 不订阅任何线程：私聊进 onDirectMessage，@bot 进 onNewMention，其余进不带模式的
  // onNewMessage，每条消息恰好到其中一个。/命令 由适配器单独派发（开头是 bot_command 实体、没有
  // @ 或 @ 的是本 bot 时只走 onSlashCommand，不再进上面三个），同样交给 handle：内置的指令
  // 由 bot 认（见 parseCommand，插件的也是，见 parsePluginCommand），其余照普通消息处理
  const handle = (raw: unknown) => bot.handle(raw as TelegramRaw);
  chat.onDirectMessage((_thread, message) => handle(message.raw));
  chat.onNewMention((_thread, message) => handle(message.raw));
  chat.onNewMessage((_thread, message) => handle(message.raw));
  chat.onSlashCommand((event) => handle(event.raw));

  try {
    await chat.initialize();
  } catch (error) {
    await adapter.transport.close();
    throw error;
  }
  const menus = createCommandMenus({
    settings: config.settings,
    plugins: () => commands?.list() ?? [],
    set: (scope, list, signal) => adapter.setCommands(scope, list, signal),
    remove: (scope, signal) => adapter.deleteCommands(scope, signal),
    logger,
    timing: menuTiming,
  });
  // 设置改了时现取一次（看得到富文本由关改成开），owner、白名单变了时重新登记指令菜单；停下时取消
  const unwatch = config.watch?.(() => {
    bot.settingsChanged();
    menus.settingsChanged();
  });
  const { chats, users } = config.settings();
  logger.info(
    {
      botUserId: adapter.botUserId,
      chats: chats.size,
      users: users.size,
      attempts: startAttempts,
    },
    'telegram.start',
  );
  // 登记指令菜单（见 menu.ts）：不拖住启动
  const commandsRegistered = menus.start();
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
    })
    // 不和积压、打开会话争
    .then(() => lateImages.start());

  return {
    bot: { ...bot, manageMember: members.manage, deleteMessages: messages.remove },
    adapter,
    /**
     * 确认按钮不再收点击，等着点的丢掉，正在执行的做完（ADR-0048）。结果要写进会话，核心服务退出时在关会话之前先调它；
     * stop() 里也会调
     */
    closeConfirmations,
    /** 离线积压处理完、其余会话也已打开（测试用） */
    caughtUp,
    /** 启动时的那一轮指令菜单登记完（成功或失败都算，测试用） */
    commandsRegistered,
    /** 插件的指令变了：一会儿没再变就重新登记指令菜单 */
    commandsChanged: menus.changed,
    /** 正在进行的指令菜单登记做完（测试用） */
    menuSettled: menus.settled,
    link(): TelegramLink {
      return {
        connected: adapter.connected,
        lastOnlineAt: adapter.lastPolledAt,
        username: username(),
      };
    },
    async stop(): Promise<void> {
      unwatch?.();
      await Promise.all([menus.stop(), lateImages.stop(), closeConfirmations()]);
      await chat.shutdown();
      await bot.close();
      // 回复都收尾了：关掉连接池（还在路上的以出错结束）
      await adapter.transport.close();
      logger.info({}, 'telegram.stop');
    },
  };
}
