import type { Logger } from '../../core/index.js';
import type { TelegramAccess } from '../plugin-host/core-modules.js';
import { deviceName } from './device.js';
import type { AuthEvent } from './service.js';

// 登录通知（ADR-0034）：登录成功、IP 被锁、合计那一道停下、改密码、添加和删除通行密钥时，经 Telegram 前端「发到
// 聊天、不进历史」的那条路（插件的 ctx.telegram.send 用的那个）私聊发给设置里的那个用户。她看不到，面板的私聊里也
// 没有。按原文发普通消息，不按 Markdown 转

/** 钟点：24 小时制的 HH:MM，按 timeZone（没给时按核心服务进程的时区） */
function clockOf(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}),
  }).format(at);
}

/** 一条通知的正文，逐行（用户审过的字，见 docs/behavior/server.md「登录通知」）。Telegram 的消息本来带时间，不另写 */
export function loginNotifyText(event: AuthEvent, timeZone?: string): string {
  const from = (ip: string, userAgent: string) => [`IP：${ip}`, `设备：${deviceName(userAgent)}`];
  const lines = (() => {
    switch (event.kind) {
      case 'login':
        return [
          '面板登录',
          event.method === 'passkey' ? `方式：通行密钥「${event.passkey}」` : '方式：密码',
          ...from(event.ip, event.userAgent),
        ];
      case 'locked':
        return ['密码登录已锁定', `IP：${event.ip}`, `解除时间：${clockOf(event.until, timeZone)}`];
      case 'paused':
        return [
          '密码登录已暂停：各来源合计失败次数过多',
          `恢复时间：${clockOf(event.until, timeZone)}`,
          '通行密钥不受影响。',
        ];
      case 'password-changed':
        return ['面板密码已修改，其他设备已退出登录', ...from(event.ip, event.userAgent)];
      case 'passkey-added':
        return [`已添加通行密钥「${event.passkey}」`, ...from(event.ip, event.userAgent)];
      case 'passkey-deleted':
        return [`已删除通行密钥「${event.passkey}」`, ...from(event.ip, event.userAgent)];
    }
  })();
  return lines.join('\n');
}

/**
 * 登录通知的发送：notify 交给 createAuth。没填登录通知、没启动或还没连上 Telegram、核心服务正在退出时不发；不等它发完（接口
 * 照常回）；发不出（不在白名单里、Telegram 出错）只记日志，不记正文
 */
export function createLoginNotifier({
  userId,
  telegram,
  closing,
  logger,
  timeZone,
}: {
  /** 发给谁：LUOLI_LOGIN_NOTIFY 此刻的值；未填写时 undefined */
  userId: () => string | undefined;
  /** Telegram 前端；没启动时 undefined */
  telegram: () => Pick<TelegramAccess, 'post'> | undefined;
  /** 核心服务正在退出 */
  closing: () => boolean;
  logger: Logger;
  /** 钟点用的时区；不给时按进程的时区（测试里给定） */
  timeZone?: string;
}) {
  return {
    notify(event: AuthEvent): void {
      const to = userId();
      if (to === undefined || closing()) return;
      const bot = telegram();
      if (!bot) return;
      const text = loginNotifyText(event, timeZone);
      void bot.post(to, text, undefined, { plain: true }).then(
        (result) => {
          if (result.ok) logger.info({ kind: event.kind }, 'auth.notified');
          else logger.warn({ kind: event.kind, reason: result.reason }, 'auth.notify_failed');
        },
        (error: unknown) =>
          logger.warn({ kind: event.kind, error: (error as Error).message }, 'auth.notify_failed'),
      );
    },
  };
}
