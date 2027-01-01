import type { Logger, Storage } from '../core/index.js';
import { startTelegram } from '../telegram/app.js';
import type { TelegramConfig } from '../telegram/config.js';
import type { Avatars } from './avatars.js';
import type { Contacts } from './contacts/service.js';
import type { PluginCommands } from './plugin-host/commands.js';
import type { Events } from './events.js';
import type { Live } from './live.js';
import { deliveryReasons, type Deliveries, type FileOutcome } from './send-files/deliver.js';
import type { SessionEvents } from './session-events.js';
import type { Sessions } from './sessions.js';
import type { Status } from './status.js';
import { lastSeqOf } from './tasks/due.js';

/**
 * 在洛璃服务里启动 Telegram 前端，连上了才返回（连不上时一直重试，见 startTelegram；signal 中止）。下面说的都是连上
 * 以后的事，没连上时什么都没接上。会话对象从会话管理取；等待合并、回复中又被触发等通知交给「此刻」；
 * 连上、断开 Telegram 时推 status 事件。启动好之后状态改从它读连接，并推一次 status
 * （这时已经拿到 bot 的用户名）。启动期间的连接变化不单独推，由启动好后的那一次带上。
 * 给了 sessionEvents 时，启动好之后登记 Telegram 的到点入口：交给 bot 当作一次触发，马上返回；
 * 「这个会话还收不收」由 bot 照白名单回答。
 * 给了投递方时，登记 Telegram 的投递（ADR-0024，发送文件的两个工具用）：文件交给 bot，发到这个会话正在进行的
 * 那次回复的聊天；没发出的组照 bot 给的原因换成给模型看的那一句（Telegram 返回的状态码，或连不上）。开始下载时
 * 由 bot 显示上传的状态。
 * 给了头像的服务时，Telegram 前端接上它（见 avatars.ts）；给了 contacts 时，白名单外的人和群报告给它。
 * 给了插件的指令时，bot 认它们、指令菜单里有它们；插件的指令变了由调用方调返回的 commandsChanged()。
 * 返回的 detach 撤掉在这里登记的几样（到点入口、投递方、状态里的连接），停好以后由调用方调。
 * 其余参数原样交给 startTelegram（测试里调小轮询的时长）
 */
export async function startTelegramFrontend({
  config,
  sessions,
  storage,
  logger,
  live,
  status,
  events,
  sessionEvents,
  deliveries,
  avatars,
  contacts,
  commands,
  ...options
}: {
  config: TelegramConfig;
  sessions: Pick<Sessions, 'open'>;
  /** 包过一层的存储（写入有通知） */
  storage: Storage;
  logger: Logger;
  live: Pick<Live, 'round'>;
  status: Status;
  /** 网页服务关着时没有 */
  events?: Pick<Events, 'broadcast'>;
  /** 登记到点入口 */
  sessionEvents?: Pick<SessionEvents, 'register'>;
  /** 发送文件的投递方：登记 Telegram 的投递 */
  deliveries?: Pick<Deliveries, 'register'>;
  /** 头像的服务（只在开着网页服务时有）：Telegram 前端接上它，见到谁报告给它，它要取时经 Bot API 取 */
  avatars?: Pick<Avatars, 'connect'>;
  /** 白名单外的人和群（只在开着网页服务时有） */
  contacts?: Pick<Contacts, 'report'>;
  /** 插件的指令（ADR-0030） */
  commands?: Pick<PluginCommands, 'has' | 'run' | 'list'>;
} & Pick<
  Parameters<typeof startTelegram>[0],
  | 'pollTimeoutSeconds'
  | 'typingIntervalMs'
  | 'state'
  | 'db'
  | 'fileStore'
  | 'signal'
  | 'onStartRetry'
  | 'redact'
  | 'confirmClock'
>) {
  let started = false;
  const announce = () => events?.broadcast('status', status.status());
  const telegram = await startTelegram({
    config,
    open: (conversationId, openOptions) => sessions.open(conversationId, openOptions),
    storage,
    logger,
    onRound: (notice) => live.round(notice),
    onConnectionChange: () => {
      if (started) announce();
    },
    ...(avatars ? { avatars: (fetch) => avatars.connect('telegram', fetch) } : {}),
    ...(contacts ? { contacts: contacts.report } : {}),
    ...(commands ? { commands } : {}),
    ...options,
  });
  const unlink = status.attachTelegram(() => telegram.link());
  const closeEntrance = sessionEvents?.register('telegram', {
    deliver: (due) =>
      telegram.bot.due({
        conversationId: due.conversationId,
        tasks: due.tasks,
        seq: lastSeqOf(due),
      }),
    accepts: (conversationId) => telegram.bot.accepts(conversationId),
  });
  const endDelivery = deliveries?.register(
    'telegram',
    async ({ conversationId, toolCallId, groups, caption, signal }) => {
      const results = await telegram.bot.deliverFiles(conversationId, {
        ...(toolCallId === undefined ? {} : { toolCallId }),
        groups,
        ...(caption === undefined ? {} : { caption }),
        signal,
      });
      return groups.map((group, at): FileOutcome[] => {
        const result = results[at]!;
        const outcome: FileOutcome = result.sent
          ? { sent: true }
          : {
              sent: false,
              reason:
                result.failure.kind === 'rejected'
                  ? deliveryReasons.rejected(result.failure.status)
                  : deliveryReasons.network,
            };
        return group.map(() => outcome);
      });
    },
    { prepare: ({ conversationId }) => telegram.bot.prepareFiles(conversationId) },
  );
  started = true;
  announce();
  return {
    ...telegram,
    detach(): void {
      endDelivery?.();
      closeEntrance?.();
      unlink();
    },
  };
}
