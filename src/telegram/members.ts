import { randomBytes } from 'node:crypto';
import type { TelegramCallbackQuery } from '@chat-adapter/telegram';
import { durationText, type Logger } from '../core/index.js';
import { refusalOf } from './adapter.js';
import { systemClock, type Clock } from './arrivals.js';
import type { ChatTarget } from './bot.js';
import { commandDeniedText } from './command.js';
import type { TelegramSettings } from './config.js';
import { describeFailure } from './failure.js';
import { displayName, isAllowedChat, isRecord } from './message.js';

/* 管理群成员，和执行之前的确认按钮（ADR-0048）。是不是 owner 要求的由核心服务先看过（见 plugin-host/owner-request.ts），
   这里管后面的：对象和群对不对、向 Telegram 查两边的身份、发按钮、认点击、执行、把结果写回那条消息和会话。
   - 等着点的只在内存里：重启、退出就作废。按钮里只有随机的编号和是哪个钮，要做什么从这里取，群里的人改不了。
   - 点击先从等着的里面拿掉再做别的，所以连点、「确认」和「取消」几乎同时点，都只算先到的那一下。
   - 点击不经过她，也不排在回复后面。 */

/** 确认按钮多久以后作废 */
export const confirmMs = 5 * 60_000;

/** 移出时先封禁这么久：接着的解除没成时，最迟到这时自己解除 */
const kickBanMs = 5 * 60_000;

/** 退出时正在执行的最多等这么久，和等进行中的回复同一个数 */
const closeGraceMs = 10_000;

/** Telegram 给的说明最多用多少个字 */
const maxDescriptionChars = 200;

/** 消息底下的一个按钮：上面的字，点了以后 Telegram 带回来的数据 */
export type Button = { text: string; data: string };

export type MemberAction = 'ban' | 'kick' | 'mute' | 'unban' | 'unmute';

/** 限制成员能做什么（Bot API 的 ChatPermissions）：没写的 Telegram 当 false */
export type ChatPermissions = Readonly<Record<string, boolean>>;

const sendPermissions = [
  'can_send_messages',
  'can_send_audios',
  'can_send_documents',
  'can_send_photos',
  'can_send_videos',
  'can_send_video_notes',
  'can_send_voice_notes',
  'can_send_polls',
  'can_send_other_messages',
  'can_add_web_page_previews',
];
/** 解除限制要把每一项都写成 true，少写一项就还限制着那一项 */
const allPermissions = [
  ...sendPermissions,
  'can_react_to_messages',
  'can_edit_tag',
  'can_change_info',
  'can_invite_users',
  'can_pin_messages',
  'can_manage_topics',
];
const all = (names: readonly string[], value: boolean): ChatPermissions =>
  Object.fromEntries(names.map((name) => [name, value]));

/** 向 Telegram 发的几样（适配器实现，见 adapter.ts）；没成时抛错 */
export type MemberApi = {
  /** 发一条底下带按钮的普通消息，文字原样、不带链接预览；返回它的 id */
  ask(
    target: ChatTarget,
    text: string,
    buttons: readonly Button[],
    replyTo?: number,
  ): Promise<number | undefined>;
  /** 换掉一条消息的文字，去掉按钮 */
  editText(chatId: string, messageId: number, text: string): Promise<void>;
  answer(queryId: string, text?: string): Promise<void>;
  /** getChatMember 的 ChatMember，原样 */
  member(chatId: string, uid: string): Promise<unknown>;
  ban(chatId: string, uid: string, until?: number): Promise<void>;
  unban(chatId: string, uid: string): Promise<void>;
  restrict(
    chatId: string,
    uid: string,
    permissions: ChatPermissions,
    until?: number,
  ): Promise<void>;
};

/** 核心服务交来的一次要求：已经看过是 owner 在这个群里自己写了字要求的 */
export type MemberRequest = {
  conversationId: string;
  /** 会话所在的群，不是工具的参数 */
  chatId: string;
  action: MemberAction;
  /** 对象的用户 id，十进制的正整数，没有前导的零 */
  uid: string;
  /** 时长（分钟），只有 ban、mute 有；没有时是永久 */
  minutes?: number;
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

/** 没做的原因。closing、not-allowed、not-owner 的字由核心服务给（和它自己看的时候是同几句） */
type SharedRefusal = 'closing' | 'not-allowed' | 'not-owner';
type OwnRefusal =
  'self-or-owner' | 'not-supergroup' | 'target-banned' | 'not-sent' | Failure['kind'];
export type MemberOutcome =
  | { ok: true; text: string }
  | { ok: false; reason: SharedRefusal }
  | { ok: false; reason: OwnRefusal; error: string };

/**
 * Telegram 那边没成：她没有权限、对方是管理员、别的拒绝（带说明）、没有得到答复（说不准做了没有）
 */
type Failure =
  { kind: 'no-rights' | 'target-admin' | 'no-answer' } | { kind: 'refused'; description: string };

/** 一个等着点的确认 */
type Confirmation = {
  request: MemberRequest;
  /** 要做的事写成的一行，如「封禁 张三（123456），永久」 */
  line: string;
  /** 确认消息的 id；还在发的时候没有 */
  messageId?: number;
  /** 什么时候作废；还在发的时候没有 */
  expiresAt?: number;
  stopTimer?: () => void;
};

const verbs: Record<MemberAction, string> = {
  ban: '封禁',
  kick: '移出',
  mute: '禁言',
  unban: '解除封禁',
  unmute: '解除禁言',
};

const askedText =
  '已发送确认按钮，5 分钟内有效。点击「确认」后才会执行，结果以事件告知。无需复述操作内容。';
const notSentText = '确认按钮发送失败，未执行';
const targetText = '不能对你自己或 owner 执行此操作';
const invalidText = '此确认已失效';
const uncertainText = 'Telegram 没有响应，是否已生效不确定';

const noRightsText = '你在此群聊中没有相应的管理员权限';
const targetAdminText = '对方是群管理员，Telegram 不允许此操作';
const refusedText = (description: string) => `Telegram 拒绝了此操作：${description}`;

/** 当场执行没成时给她看的一句 */
function failureForModel(failure: Failure): string {
  switch (failure.kind) {
    case 'no-rights':
      return noRightsText;
    case 'target-admin':
      return targetAdminText;
    case 'refused':
      return refusedText(failure.description);
    case 'no-answer':
      return uncertainText;
  }
}

/** 点了以后没成时，写在那条消息和事件里的原因 */
function failureForChat(failure: Failure): string {
  switch (failure.kind) {
    case 'no-rights':
      return '没有相应的管理员权限';
    case 'target-admin':
      return '对方是群管理员';
    case 'refused':
      return failure.description;
    case 'no-answer':
      return uncertainText;
  }
}

// Telegram 拒绝时只有说明分得出原因，说明是给人看的英文：认得窄，认不出时照原样给说明，不会说错
const adminTarget = /administrator of the chat|chat owner|USER_ADMIN_INVALID/i;
const noRights = /not enough rights|CHAT_ADMIN_REQUIRED|need administrator rights/i;

function failureOf(error: unknown): Failure {
  const refusal = refusalOf(error);
  if (!refusal) return { kind: 'no-answer' };
  const description = shortened(refusal.description);
  if (adminTarget.test(description)) return { kind: 'target-admin' };
  if (refusal.status === 403 || noRights.test(description)) return { kind: 'no-rights' };
  return { kind: 'refused', description };
}

/**
 * 是不是超级群。超级群的 id 是 -100 后面接 10 位以上的数；只看开头的话，id 碰巧是 -100 几的普通群也算进来了
 */
function isSupergroup(chatId: string): boolean {
  return Number(chatId) < -1_000_000_000_000;
}

function oneLine(text: string): string {
  return text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

/** Telegram 给的说明，压成一行、截短 */
function shortened(description: string): string {
  return [...oneLine(description)].slice(0, maxDescriptionChars).join('');
}

/**
 * 对方写成「张三（123456）」。名字是对方自己起的，owner 照着这一行点「确认」：压成一行，去掉会改变文字左右次序的控制符，
 * 不让名字把后面的 uid 显示成别的。没有名字的（注销了的账号）只写 uid
 */
function describeMember(member: Record<string, unknown>, uid: string): string {
  const user = isRecord(member.user) ? member.user : {};
  const name = oneLine(
    displayName({
      first_name: typeof user.first_name === 'string' ? user.first_name : '',
      ...(typeof user.last_name === 'string' ? { last_name: user.last_name } : {}),
    }).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ''),
  );
  return name ? `${name}（${uid}）` : uid;
}

const seconds = (ms: number) => Math.floor(ms / 1000);

/** 到什么时候：此刻时区的月日和时分，跨年时带上年份 */
function untilText(until: Date, now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${pad(until.getMonth() + 1)}-${pad(until.getDate())}`;
  const year = until.getFullYear() === now.getFullYear() ? '' : `${until.getFullYear()}-`;
  return `${year}${day} ${pad(until.getHours())}:${pad(until.getMinutes())}`;
}

/** 按钮带的数据：m、编号、是哪个钮。认不出的不是这里发的 */
const buttonData = (id: string, yes: boolean) => `m:${id}:${yes ? 'y' : 'n'}`;
function parseButton(data: string | undefined): { id: string; yes: boolean } | undefined {
  const match = /^m:([\w-]+):([yn])$/.exec(data ?? '');
  return match ? { id: match[1]!, yes: match[2] === 'y' } : undefined;
}

/** 这条消息底下此刻有没有带着 data 的按钮 */
function hasButton(message: unknown, data: string | undefined): boolean {
  const markup = isRecord(message) ? message.reply_markup : undefined;
  const rows =
    isRecord(markup) && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard : [];
  return rows.flat().some((button) => isRecord(button) && button.callback_data === data);
}

export type Members = ReturnType<typeof createMembers>;

export function createMembers({
  api,
  inReply,
  botId,
  settings,
  logger,
  redact,
  clock = systemClock,
}: {
  api: MemberApi;
  /** 在这个会话正在进行的那次回复的发送队列里做一件事（见 bot.ts 的 inReply） */
  inReply: <T>(
    conversationId: string,
    options: { toolCallId?: string; signal: AbortSignal },
    task: (target: ChatTarget, quote: number | undefined) => Promise<T>,
  ) => Promise<T>;
  /** bot 自己的用户 id */
  botId: () => string | undefined;
  settings: () => TelegramSettings;
  logger: Logger;
  redact: (text: string) => string;
  clock?: Clock;
}) {
  /** 等着点的，按编号 */
  const waiting = new Map<string, Confirmation>();
  /** 这次运行里已经有了结果的编号：再点只弹字。不在这里也不在 waiting 里的是以前运行时发的 */
  const settled = new Set<string>();
  /** 正在做的（执行、换字、写事件、应答），关闭时等它们 */
  const running = new Set<Promise<void>>();
  let closing = false;

  function track(work: Promise<void>): void {
    const tracked = work
      .catch((error: unknown) =>
        logger.error({ error: describeFailure(error, redact) }, 'telegram.member_failed'),
      )
      .finally(() => running.delete(tracked));
    running.add(tracked);
  }

  const fieldsOf = ({ action, conversationId, chatId, uid, minutes }: MemberRequest) => ({
    action,
    conversationId,
    chatId,
    uid,
    ...(minutes === undefined ? {} : { minutes }),
  });

  function sendFailed(method: string, chatId: string, error: unknown): void {
    logger.warn(
      { chatId, from: 'members', method, error: describeFailure(error, redact) },
      'telegram.send_failed',
    );
  }

  /** 照此刻的设置，这次要求还作不作数 */
  function blocked({ chatId, requester }: MemberRequest): SharedRefusal | undefined {
    if (closing) return 'closing';
    const current = settings();
    if (!isAllowedChat(chatId, current)) return 'not-allowed';
    return current.owner === requester ? undefined : 'not-owner';
  }

  /** 查一个人此刻在群里的身份。查的时候被拒，说明照原样给，不去分是哪一种 */
  async function lookUp(
    chatId: string,
    uid: string,
  ): Promise<
    | { ok: true; member: Record<string, unknown> }
    | { ok: false; reason: 'refused' | 'no-answer'; error: string }
  > {
    try {
      const member = await api.member(chatId, uid);
      return { ok: true, member: isRecord(member) ? member : {} };
    } catch (error) {
      const refusal = refusalOf(error);
      return refusal
        ? { ok: false, reason: 'refused', error: refusedText(shortened(refusal.description)) }
        : { ok: false, reason: 'no-answer', error: 'Telegram 没有响应，未执行' };
    }
  }

  /** 照要求执行，不重试 */
  async function execute(
    request: MemberRequest,
  ): Promise<{ ok: true; until?: Date } | ({ ok: false } & Failure)> {
    const { action, chatId, uid, minutes } = request;
    const until = minutes === undefined ? undefined : new Date(clock.now() + minutes * 60_000);
    const untilDate = until && seconds(until.getTime());
    try {
      switch (action) {
        case 'ban':
          await api.ban(chatId, uid, untilDate);
          break;
        case 'kick':
          await kick(request);
          break;
        case 'mute':
          await api.restrict(chatId, uid, all(sendPermissions, false), untilDate);
          break;
        case 'unban':
          await api.unban(chatId, uid);
          break;
        case 'unmute':
          await api.restrict(chatId, uid, all(allPermissions, true));
          break;
      }
    } catch (error) {
      const failure = failureOf(error);
      logger.info({ ...fieldsOf(request), result: failure.kind }, 'telegram.member_result');
      return { ok: false, ...failure };
    }
    logger.info({ ...fieldsOf(request), result: 'done' }, 'telegram.member_result');
    return { ok: true, ...(until ? { until } : {}) };
  }

  /**
   * 移出：封禁会把人移出去，再解除，之后就能再加入。普通群的封禁挡不住人再加入，不用解除（也没有这个接口）。人已经移出
   * 去了，解除没成不算没成
   */
  async function kick(request: MemberRequest): Promise<void> {
    const { chatId, uid } = request;
    if (!isSupergroup(chatId)) return api.ban(chatId, uid);
    await api.ban(chatId, uid, seconds(clock.now() + kickBanMs));
    try {
      await api.unban(chatId, uid);
    } catch (error) {
      logger.warn(
        { ...fieldsOf(request), error: describeFailure(error, redact) },
        'telegram.member_unban_failed',
      );
    }
  }

  /** 一次要求（见 MemberRequest）：看对象和群，查两边的身份，发按钮或者当场执行。被中止时抛出中止的原因 */
  async function manage(request: MemberRequest): Promise<MemberOutcome> {
    const { chatId, action, uid, signal } = request;
    const stop = blocked(request);
    if (stop) return { ok: false, reason: stop };
    const self = botId() ?? '';
    if (uid === request.requester || uid === self) {
      return { ok: false, reason: 'self-or-owner', error: targetText };
    }
    if (action !== 'kick' && !isSupergroup(chatId)) {
      const what = action === 'mute' || action === 'unmute' ? '禁言' : '封禁';
      const error = `此群聊不是超级群，Telegram 不支持${what}`;
      return { ok: false, reason: 'not-supergroup', error };
    }

    const [own, target] = await Promise.all([lookUp(chatId, self), lookUp(chatId, uid)]);
    if (!own.ok) return own;
    // 只有管理员的身份里才有这一项
    if (own.member.can_restrict_members !== true) {
      return { ok: false, reason: 'no-rights', error: noRightsText };
    }
    if (!target.ok) return target;
    const { status } = target.member;
    if (status === 'creator' || status === 'administrator') {
      return { ok: false, reason: 'target-admin', error: targetAdminText };
    }
    // 移出、禁言、解除禁言会把已有的封禁也解除，等于没有人要求就放他进来。再封一次（改时长）、解除封禁照旧能做
    if (status === 'kicked' && action !== 'ban' && action !== 'unban') {
      return { ok: false, reason: 'target-banned', error: '对方已被封禁，未执行' };
    }
    signal.throwIfAborted();

    const who = describeMember(target.member, uid);
    if (action === 'unban' || action === 'unmute') return executeNow(request, who);
    return ask(request, `${verbs[action]} ${who}，${termsOf(request)}`);
  }

  /** 要做的事的后半句 */
  function termsOf({ action, minutes }: MemberRequest): string {
    if (action === 'kick') return '之后可以再次加入';
    return minutes === undefined ? '永久' : durationText(minutes);
  }

  /** 解除封禁、解除禁言：能马上改回来，也不影响别人，不用点按钮 */
  async function executeNow(request: MemberRequest, who: string): Promise<MemberOutcome> {
    const stop = blocked(request);
    if (stop) return { ok: false, reason: stop };
    const work = execute(request);
    track(work.then(() => {}));
    const result = await work;
    if (result.ok) return { ok: true, text: `已${verbs[request.action]}：${who}` };
    return { ok: false, reason: result.kind, error: failureForModel(result) };
  }

  /** 发确认消息。发出（或者还没等到 Telegram 的答复、就已经有人点了）就返回，不等点 */
  async function ask(request: MemberRequest, line: string): Promise<MemberOutcome> {
    const { conversationId, chatId, toolCallId, signal } = request;
    const id = randomBytes(12).toString('base64url');
    const buttons: Button[] = [
      { text: '确认', data: buttonData(id, true) },
      { text: '取消', data: buttonData(id, false) },
    ];
    const confirmation: Confirmation = { request, line };
    let stop: SharedRefusal | undefined;
    try {
      await inReply(
        conversationId,
        { ...(toolCallId === undefined ? {} : { toolCallId }), signal },
        async (target, quote) => {
          stop = blocked(request);
          if (stop) return;
          // 先记下再发：点击可能比发送的答复先到
          waiting.set(id, confirmation);
          confirmation.messageId = await api.ask(target, line, buttons, quote);
        },
      );
    } catch (error) {
      if (!settled.has(id)) {
        // 可能其实发出去了（没等到答复）：不留记录，点了照以前运行时发的处理
        waiting.delete(id);
        if (signal.aborted) throw error;
        sendFailed('sendMessage', chatId, error);
        return { ok: false, reason: 'not-sent', error: notSentText };
      }
    }
    stop ??= closing ? 'closing' : undefined;
    if (stop) return { ok: false, reason: stop };
    logger.info(fieldsOf(request), 'telegram.member_asked');
    if (waiting.has(id)) {
      confirmation.expiresAt = clock.now() + confirmMs;
      confirmation.stopTimer = clock.later(() => expire(id), confirmMs);
    }
    return { ok: true, text: askedText };
  }

  /** 从等着的里面拿掉：之后再点都不算 */
  function settle(id: string): void {
    waiting.get(id)?.stopTimer?.();
    waiting.delete(id);
    settled.add(id);
  }

  /** 换掉确认消息的字、去掉按钮；不在白名单里的不动。没换成只记日志 */
  async function rewrite(chatId: string, messageId: number, text: string): Promise<void> {
    if (!isAllowedChat(chatId, settings())) return;
    try {
      await api.editText(chatId, messageId, text);
    } catch (error) {
      sendFailed('editMessageText', chatId, error);
    }
  }

  /** 有了结果：先把那条消息换成 text，再往会话里写 event 告诉她 */
  async function finish(
    { request, messageId }: Confirmation,
    { text, event }: { text: string; event: string },
  ): Promise<void> {
    if (messageId !== undefined) await rewrite(request.chatId, messageId, text);
    await request.record(event);
  }

  /** 5 分钟没有人点 */
  function expire(id: string): void {
    const confirmation = waiting.get(id);
    if (!confirmation || closing) return;
    settle(id);
    const { request, line } = confirmation;
    logger.info({ ...fieldsOf(request), result: 'expired' }, 'telegram.member_confirm');
    track(
      finish(confirmation, {
        text: `已失效：${line}`,
        event: `超过 5 分钟未确认，未执行：${line}。仅供知悉，无需回复或提起。`,
      }),
    );
  }

  function cancel(confirmation: Confirmation): Promise<void> {
    const { line } = confirmation;
    return finish(confirmation, {
      text: `已取消：${line}`,
      event: `已取消，未执行：${line}。仅供知悉，无需回复或提起。`,
    });
  }

  async function confirm(confirmation: Confirmation): Promise<void> {
    const { request, line } = confirmation;
    const result = await execute(request);
    if (result.ok) {
      const { until } = result;
      const end = until ? `，至 ${untilText(until, new Date(clock.now()))}` : '';
      return finish(confirmation, {
        text: `已${line}${end}`,
        event: `已确认并执行：${line}。仅供知悉，无需回复或提起。`,
      });
    }
    const reason = failureForChat(result);
    return finish(confirmation, {
      text: `${verbs[request.action]}失败：${reason}`,
      event: `执行失败：${line}。原因：${reason}。无需回复，有人问起时说明。`,
    });
  }

  function answer(query: TelegramCallbackQuery, text?: string): void {
    track(
      api.answer(query.id, text).catch((error: unknown) => {
        sendFailed('answerCallbackQuery', String(query.message?.chat.id), error);
      }),
    );
  }

  /** 以前运行时发的按钮（重启过）：要做的事已经不知道了，把那条消息换成已失效 */
  function retire(id: string, query: TelegramCallbackQuery): void {
    const { message } = query;
    // 点击带的数据可以由改过的客户端随便填（Bot API 文档的 CallbackQuery）：底下真有这个按钮才算，不然群里谁都能把
    // bot 说过的话改成已失效；编的编号也不记。太久以前的消息 Telegram 不带内容，照样不动
    if (!message?.text || !hasButton(message, query.data)) return;
    if (String(message.from?.id) !== botId()) return;
    settled.add(id);
    track(rewrite(String(message.chat.id), message.message_id, `已失效：${message.text}`));
  }

  /** 有人点了按钮。马上返回，后面的在后台做；从不抛错 */
  function clicked(query: TelegramCallbackQuery): void {
    const button = parseButton(query.data);
    if (!button) return answer(query);
    const { id, yes } = button;
    const current = settings();
    const confirmation = waiting.get(id);
    const request = confirmation?.request;
    const log = (result: 'confirmed' | 'cancelled' | 'invalid' | 'denied') =>
      logger.info(
        { ...(request ? fieldsOf(request) : { chatId: String(query.message?.chat.id) }), result },
        'telegram.member_confirm',
      );
    const late = confirmation?.expiresAt !== undefined && clock.now() >= confirmation.expiresAt;
    if (
      !confirmation ||
      !request ||
      closing ||
      late ||
      !request.installed() ||
      !isAllowedChat(request.chatId, current)
    ) {
      log('invalid');
      answer(query, invalidText);
      if (late) expire(id);
      else if (!confirmation && !closing && !settled.has(id)) retire(id, query);
      return;
    }
    const by = String(query.from.id);
    if (by !== current.owner) {
      log('denied');
      return answer(query, commandDeniedText);
    }
    if (by !== request.requester) {
      log('invalid');
      return answer(query, invalidText);
    }
    settle(id);
    log(yes ? 'confirmed' : 'cancelled');
    answer(query);
    // 发送的答复还没到时，消息的 id 从点击里取
    confirmation.messageId ??= query.message?.message_id;
    track(yes ? confirm(confirmation) : cancel(confirmation));
  }

  let closed: Promise<void> | undefined;

  async function close(): Promise<void> {
    closing = true;
    for (const { stopTimer } of waiting.values()) stopTimer?.();
    const done = (async () => {
      while (running.size > 0) await Promise.all(running);
      return true;
    })();
    let stopTimer: (() => void) | undefined;
    const late = new Promise<false>((resolve) => {
      stopTimer = clock.later(() => resolve(false), closeGraceMs);
    });
    // 没做完的不管了：它之后换字、写事件多半会失败，那些失败都在自己那里接住、只记日志
    if (!(await Promise.race([done, late]))) {
      logger.warn({ unfinished: running.size }, 'telegram.member_unfinished');
    }
    stopTimer?.();
  }

  return {
    manage,
    clicked,
    /**
     * 关闭：不再收要求和点击，等着点的丢掉（不发请求、不写事件），正在执行的等它做完，最多 10 秒。可以调几次，都等
     * 同一次
     */
    close: (): Promise<void> => (closed ??= close()),
  };
}
