import type { MessageSelect, SelectionRefusal, TriggerRef } from './message-selection.js';

// 核心服务和 Telegram 前端之间说的话：连接的状态、一轮回复里的几件事、插件经它发消息和管理群聊。只有类型，核心服务的底座
// 引这里，不引前端的实现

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
 * 一轮回复里只有 Telegram 前端知道的几件事，告诉洛璃服务（「此刻」显示用）：
 * - wait：被触发，进入等待合并；
 * - again：回复中又被触发，这次发出后再回复一次；
 * - end：这一轮结束（回复都发完了，或者等待被放弃、没有回复，如退出时）。
 * 回复本身的进展由洛璃服务从回复的流里旁听，不经这里
 */
export type RoundNotice = { type: 'wait' | 'again' | 'end'; conversationId: string };

/** 插件经 ctx.telegram 发、编辑、删除没成的原因：正在关闭、不在白名单、Telegram 那边失败（ADR-0030） */
export type PluginSendFailure = 'closing' | 'not-allowed' | 'failed';

/** 管哪一样：按钮的数据拿它开头，日志的名字拿它写（telegram.member_asked） */
export type ConfirmKind = 'member' | 'message';

/** 核心服务交来的一次要求里，两样共有的几项：已经看过是 owner 在这个聊天里自己写了字要求的 */
export type ConfirmRequest = {
  conversationId: string;
  /** 会话所在的聊天，不是工具的参数 */
  chatId: string;
  /** 提要求的人：要求时的 owner */
  requester: string;
  /** 这次工具调用的 id：等她在它之前的话发出去再发按钮 */
  toolCallId?: string;
  signal: AbortSignal;
  /** 交来它的插件此刻还装着没有 */
  installed: () => boolean;
  /** 把结果作为事件写进会话，不叫她说话；写不进去由它自己记日志，不抛错 */
  record: (text: string) => Promise<void>;
};

/** 没做的原因。这几种的字由核心服务给（和它自己看的时候是同几句） */
export type SharedRefusal = 'closing' | 'not-allowed' | 'not-owner';
/** 交来的一次要求的结果，text、error 是给她看的字。Reason 是各自另有的原因 */
export type ConfirmOutcome<Reason extends string = never> =
  | { ok: true; text: string }
  | { ok: false; reason: SharedRefusal }
  | { ok: false; reason: Reason | 'not-sent'; error: string };

/** Telegram 那边没成：她没有权限、别的拒绝（带说明）、没有得到答复（说不准做了没有） */
export type Failure =
  { kind: 'no-rights' } | { kind: 'refused'; description: string } | { kind: 'no-answer' };

export type MemberAction = 'ban' | 'kick' | 'mute' | 'unban' | 'unmute';

/** 核心服务交来的一次要求 */
export type MemberRequest = ConfirmRequest & {
  action: MemberAction;
  /** 对象的用户 id，十进制的正整数，没有前导的零 */
  uid: string;
  /** 时长（分钟），只有 ban、mute 有；没有时是永久 */
  minutes?: number;
};

export type MemberOutcome = ConfirmOutcome<
  'self-or-owner' | 'not-supergroup' | 'target-banned' | MemberFailure['kind']
>;

/** Telegram 那边没成：比共有的几种多一种，对方是管理员 */
export type MemberFailure = Failure | { kind: 'target-admin' };

/** 核心服务交来的一次要求 */
export type DeleteRequest = ConfirmRequest & {
  select: MessageSelect;
  /** 引起这次回复的几条消息 */
  triggers: readonly TriggerRef[];
};

export type DeleteOutcome = ConfirmOutcome<SelectionRefusal['reason'] | Failure['kind']>;
