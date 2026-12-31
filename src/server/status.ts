import type { TelegramLink } from '../telegram/access.js';
import type { LastReply, ServiceStatus } from './types.js';

/**
 * 洛璃服务的状态（ServiceStatus）：启动时间、Telegram 的连接、助手的名字与唤醒词、网页会话发言人的名字、上次回复。
 * Telegram 启动好之后用 attachTelegram 接上，之后每次都从它读此刻的连接。两个名字、唤醒词每次都取当时的
 * （运行中能改，ADR-0016）
 */
export function createStatus({
  startedAt,
  name,
  webAuthor,
  telegram,
  lastReply,
  now = () => new Date(),
}: {
  startedAt: Date;
  /** 助手此刻的显示名（LUOLI_NAME） */
  name: () => string;
  /** 网页会话里发言人此刻的名字（LUOLI_WEB_NAME）；没开网页服务时没有人读状态，给空串 */
  webAuthor: () => string;
  /** 启动了 Telegram 时：它此刻的唤醒词；没启动时不给（状态里的唤醒词是空的） */
  telegram?: { wakeWords: () => readonly string[] };
  /** 上次回复（见 live.lastReply） */
  lastReply: () => LastReply | undefined;
  now?: () => Date;
}) {
  let link: (() => TelegramLink) | undefined;

  return {
    status(): ServiceStatus {
      const current = link?.();
      const last = lastReply();
      return {
        startedAt: startedAt.toISOString(),
        uptimeSeconds: Math.floor((now().getTime() - startedAt.getTime()) / 1000),
        telegram: {
          enabled: telegram !== undefined,
          connected: current?.connected ?? false,
          ...(current?.lastOnlineAt ? { lastOnlineAt: current.lastOnlineAt.toISOString() } : {}),
        },
        assistant: {
          name: name(),
          wakeWords: [...(telegram?.wakeWords() ?? [])],
          ...(current?.username ? { username: current.username } : {}),
        },
        web: { author: webAuthor() },
        ...(last ? { lastReply: last } : {}),
      };
    },

    /** Telegram 启动好了：之后从 read 读此刻的连接与 bot 的用户名。返回断开的函数，之后当作没连上 */
    attachTelegram(read: () => TelegramLink): () => void {
      link = read;
      return () => {
        if (link === read) link = undefined;
      };
    },
  };
}

export type Status = ReturnType<typeof createStatus>;
