import { randomBytes } from 'node:crypto';
import type { TelegramCallbackQuery } from '@chat-adapter/telegram';
import type { Author, Logger } from '../core/index.js';
import { refusalOf } from './adapter.js';
import { systemClock, type Clock } from './arrivals.js';
import type { ChatTarget } from './bot.js';
import { commandDeniedText } from './command.js';
import type { TelegramSettings } from './config.js';
import { describeFailure } from './failure.js';
import { displayName, isAllowedChat, isRecord } from './message.js';

/* 执行之前的确认按钮（ADR-0048），管理成员（members.ts）和删除消息（messages.ts）各用一份：发按钮、认点击、把结果写回那条
   消息和会话。要做的事由它们给。
   - 等着点的只在内存里：重启、退出就作废。按钮里只有随机的编号和是哪个钮，要做什么从这里取，群里的人改不了。
   - 点击先从等着的里面拿掉再做别的，所以连点、「确认」和「取消」几乎同时点，都只算先到的那一下。
   - 点击不经过她，也不排在回复后面。 */

/** 确认按钮多久以后作废 */
export const confirmMs = 5 * 60_000;

/** 退出时正在执行的最多等这么久，和等进行中的回复同一个数 */
const closeGraceMs = 10_000;

/** Telegram 给的说明最多用多少个字 */
const maxDescriptionChars = 200;

/** 消息底下的一个按钮：上面的字，点了以后 Telegram 带回来的数据 */
export type Button = { text: string; data: string };

/** 管哪一样：按钮的数据拿它开头，日志的名字拿它写（telegram.member_asked） */
export type ConfirmKind = 'member' | 'message';
const prefixes: Record<ConfirmKind, string> = { member: 'm', message: 'd' };

/** 向 Telegram 发的几样（适配器实现，见 adapter.ts）；没成时抛错 */
export type ConfirmApi = {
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
};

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

/** 点了「确认」以后要做的事 */
export type ConfirmAction = {
  /**
   * 要做的事写成的一行，如「封禁 张三（123456），永久」：确认消息的第一行，之后换成的字、写给她的事件里也是它，所以不带
   * 消息的内容
   */
  line: string;
  /** 确认消息里接在后面的几行，只给点的人看 */
  details?: readonly string[];
  /** 没成时的说法用的动词，如「封禁」 */
  verb: string;
  /** 日志带的几项 */
  fields: object;
  /** 执行，不重试、不抛错。by 是点的人；note 接在「已…」后面，reason 是没成的原因 */
  run: (by: Author) => Promise<{ ok: true; note?: string } | { ok: false; reason: string }>;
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

const askedText =
  '已发送确认按钮，5 分钟内有效。点击「确认」后才会执行，结果以事件告知。无需复述操作内容。';
const notSentText = '确认按钮发送失败，未执行';
const invalidText = '此确认已失效';
export const uncertainText = 'Telegram 没有响应，是否已生效不确定';
export const noRightsText = '你在此群聊中没有相应的管理员权限';
export const refusedText = (description: string) => `Telegram 拒绝了此操作：${description}`;

/** 点了以后没成时，写在那条消息和事件里的原因 */
export function failureForChat(failure: Failure): string {
  switch (failure.kind) {
    case 'no-rights':
      return '没有相应的管理员权限';
    case 'refused':
      return failure.description;
    case 'no-answer':
      return uncertainText;
  }
}

// Telegram 拒绝时只有说明分得出原因，说明是给人看的英文：认得窄，认不出时照原样给说明，不会说错
const noRights = /not enough rights|CHAT_ADMIN_REQUIRED|need administrator rights/i;

export function failureOf(error: unknown): Failure {
  const refusal = refusalOf(error);
  if (!refusal) return { kind: 'no-answer' };
  const description = shortened(refusal.description);
  if (refusal.status === 403 || noRights.test(description)) return { kind: 'no-rights' };
  return { kind: 'refused', description };
}

/** 动手之前向 Telegram 查一样东西。查的时候被拒，说明照原样给，不去分是哪一种 */
export async function lookUp(
  ask: () => Promise<unknown>,
): Promise<
  | { ok: true; found: Record<string, unknown> }
  | { ok: false; reason: 'refused' | 'no-answer'; error: string }
> {
  try {
    const found = await ask();
    return { ok: true, found: isRecord(found) ? found : {} };
  } catch (error) {
    const refusal = refusalOf(error);
    return refusal
      ? { ok: false, reason: 'refused', error: refusedText(shortened(refusal.description)) }
      : { ok: false, reason: 'no-answer', error: 'Telegram 没有响应，未执行' };
  }
}

/**
 * 是不是超级群。超级群的 id 是 -100 后面接 10 位以上的数；只看开头的话，id 碰巧是 -100 几的普通群也算进来了
 */
export function isSupergroup(chatId: string): boolean {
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
 * 别人起的名字、写的字放进确认消息之前：压成一行，去掉会改变文字左右次序的控制符。owner 照着确认消息点「确认」，不让它们把
 * 后面的字显示成别的
 */
export function plainLine(text: string): string {
  return oneLine(text.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ''));
}

/** 这条消息底下此刻有没有带着 data 的按钮 */
function hasButton(message: unknown, data: string | undefined): boolean {
  const markup = isRecord(message) ? message.reply_markup : undefined;
  const rows =
    isRecord(markup) && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard : [];
  return rows.flat().some((button) => isRecord(button) && button.callback_data === data);
}

/** 一个等着点的确认 */
type Confirmation = {
  request: ConfirmRequest;
  action: ConfirmAction;
  /** 确认消息的 id；还在发的时候没有 */
  messageId?: number;
  /** 什么时候作废；还在发的时候没有 */
  expiresAt?: number;
  stopTimer?: () => void;
};

/** 建一份确认按钮要的几样 */
export type ConfirmDeps = {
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
};

export type Confirmations = ReturnType<typeof createConfirmations>;

export function createConfirmations(
  kind: ConfirmKind,
  {
    api,
    inReply,
    botId,
    settings,
    logger,
    redact,
    clock = systemClock,
  }: ConfirmDeps & { api: ConfirmApi },
) {
  /** 等着点的，按编号 */
  const waiting = new Map<string, Confirmation>();
  /** 这次运行里已经有了结果的编号：再点只弹字。不在这里也不在 waiting 里的是以前运行时发的 */
  const settled = new Set<string>();
  /** 正在做的（执行、换字、写事件、应答），关闭时等它们 */
  const running = new Set<Promise<void>>();
  let closing = false;

  const buttonData = (id: string, yes: boolean) => `${prefixes[kind]}:${id}:${yes ? 'y' : 'n'}`;
  /** 按钮带的数据认成编号、是哪个钮。认不出的不是这一份发的 */
  function parseButton(data: string | undefined): { id: string; yes: boolean } | undefined {
    const match = /^(\w):([\w-]+):([yn])$/.exec(data ?? '');
    return match?.[1] === prefixes[kind] ? { id: match[2]!, yes: match[3] === 'y' } : undefined;
  }

  function track(work: Promise<void>): void {
    const tracked = work
      .catch((error: unknown) =>
        logger.error({ error: describeFailure(error, redact) }, `telegram.${kind}_failed`),
      )
      .finally(() => running.delete(tracked));
    running.add(tracked);
  }

  function sendFailed(method: string, chatId: string, error: unknown): void {
    logger.warn(
      { chatId, from: `${kind}s`, method, error: describeFailure(error, redact) },
      'telegram.send_failed',
    );
  }

  /** 照此刻的设置，这次要求还作不作数 */
  function blocked({ chatId, requester }: ConfirmRequest): SharedRefusal | undefined {
    if (closing) return 'closing';
    const current = settings();
    if (!isAllowedChat(chatId, current)) return 'not-allowed';
    return current.owner === requester ? undefined : 'not-owner';
  }

  /** 发确认消息。发出（或者还没等到 Telegram 的答复、就已经有人点了）就返回，不等点。被中止时抛出中止的原因 */
  async function ask(request: ConfirmRequest, action: ConfirmAction): Promise<ConfirmOutcome> {
    const { conversationId, chatId, toolCallId, signal } = request;
    const id = randomBytes(12).toString('base64url');
    const buttons: Button[] = [
      { text: '确认', data: buttonData(id, true) },
      { text: '取消', data: buttonData(id, false) },
    ];
    const text = [action.line, ...(action.details ?? [])].join('\n');
    const confirmation: Confirmation = { request, action };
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
          confirmation.messageId = await api.ask(target, text, buttons, quote);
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
    logger.info(action.fields, `telegram.${kind}_asked`);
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
    const { line, fields } = confirmation.action;
    logger.info({ ...fields, result: 'expired' }, `telegram.${kind}_confirm`);
    track(
      finish(confirmation, {
        text: `已失效：${line}`,
        event: `超过 5 分钟未确认，未执行：${line}。仅供知悉，无需回复或提起。`,
      }),
    );
  }

  function cancel(confirmation: Confirmation): Promise<void> {
    const { line } = confirmation.action;
    return finish(confirmation, {
      text: `已取消：${line}`,
      event: `已取消，未执行：${line}。仅供知悉，无需回复或提起。`,
    });
  }

  async function confirm(confirmation: Confirmation, by: Author): Promise<void> {
    const { line, verb, run } = confirmation.action;
    const result = await run(by);
    if (result.ok) {
      return finish(confirmation, {
        text: `已${line}${result.note ?? ''}`,
        event: `已确认并执行：${line}。仅供知悉，无需回复或提起。`,
      });
    }
    return finish(confirmation, {
      text: `${verb}失败：${result.reason}`,
      event: `执行失败：${line}。原因：${result.reason}。无需回复，有人问起时说明。`,
    });
  }

  function answer(query: TelegramCallbackQuery, text?: string): void {
    track(
      api.answer(query.id, text).catch((error: unknown) => {
        sendFailed('answerCallbackQuery', String(query.message?.chat.id), error);
      }),
    );
  }

  /** 以前运行时发的按钮（重启过）：要做的事已经不知道了，把那条消息换成已失效，只留第一行（见 ConfirmAction 的 line） */
  function retire(id: string, query: TelegramCallbackQuery): void {
    const { message } = query;
    // 点击带的数据可以由改过的客户端随便填（Bot API 文档的 CallbackQuery）：底下真有这个按钮才算，不然群里谁都能把
    // bot 说过的话改成已失效；编的编号也不记。太久以前的消息 Telegram 不带内容，照样不动
    if (!message?.text || !hasButton(message, query.data)) return;
    if (String(message.from?.id) !== botId()) return;
    settled.add(id);
    const [line] = message.text.split('\n');
    track(rewrite(String(message.chat.id), message.message_id, `已失效：${line}`));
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
        { ...(confirmation?.action.fields ?? { chatId: String(query.message?.chat.id) }), result },
        `telegram.${kind}_confirm`,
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
    track(
      yes ? confirm(confirmation, { id: by, name: displayName(query.from) }) : cancel(confirmation),
    );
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
      logger.warn({ unfinished: running.size }, `telegram.${kind}_unfinished`);
    }
    stopTimer?.();
  }

  return {
    /** 此刻的时间，和按钮作废用同一个时钟 */
    now: () => clock.now(),
    blocked,
    /** 关闭时等 work 做完 */
    track,
    ask,
    /** 这个按钮是不是这一份发的（只看开头） */
    owns: (query: TelegramCallbackQuery) => parseButton(query.data) !== undefined,
    clicked,
    /**
     * 关闭：不再收要求和点击，等着点的丢掉（不发请求、不写事件），正在执行的等它做完，最多 10 秒。可以调几次，都等
     * 同一次
     */
    close: (): Promise<void> => (closed ??= close()),
  };
}
