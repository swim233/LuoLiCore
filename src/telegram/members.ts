import { durationText } from '../core/index.js';
import { refusalOf } from './adapter.js';
import { systemClock } from './arrivals.js';
import {
  createConfirmations,
  failureForChat,
  failureOf,
  isSupergroup,
  lookUp,
  noRightsText,
  plainLine,
  refusedText,
  uncertainText,
  type ConfirmApi,
  type ConfirmDeps,
  type ConfirmOutcome,
  type ConfirmRequest,
  type Failure,
} from './confirm.js';
import { describeFailure } from './failure.js';
import { displayName, isRecord } from './message.js';

/* 管理群成员（ADR-0048）。是不是 owner 要求的由核心服务先看过（见 plugin-host/owner-request.ts），这里管后面的：对象和群
   对不对、向 Telegram 查两边的身份、执行。发按钮、认点击见 confirm.ts。 */

/** 移出时先封禁这么久：接着的解除没成时，最迟到这时自己解除 */
const kickBanMs = 5 * 60_000;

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
export type MemberApi = ConfirmApi & {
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
type MemberFailure = Failure | { kind: 'target-admin' };

const verbs: Record<MemberAction, string> = {
  ban: '封禁',
  kick: '移出',
  mute: '禁言',
  unban: '解除封禁',
  unmute: '解除禁言',
};

const targetText = '不能对你自己或 owner 执行此操作';
const targetAdminText = '对方是群管理员，Telegram 不允许此操作';

/** 当场执行没成时给她看的一句 */
function failureForModel(failure: MemberFailure): string {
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

// 认法同 confirm.ts 的 failureOf：认得窄
const adminTarget = /administrator of the chat|chat owner|USER_ADMIN_INVALID/i;

function memberFailureOf(error: unknown): MemberFailure {
  if (adminTarget.test(refusalOf(error)?.description ?? '')) return { kind: 'target-admin' };
  return failureOf(error);
}

/** 对方写成「张三（123456）」。名字是对方自己起的（见 plainLine）。没有名字的（注销了的账号）只写 uid */
function describeMember(member: Record<string, unknown>, uid: string): string {
  const user = isRecord(member.user) ? member.user : {};
  const name = plainLine(
    displayName({
      first_name: typeof user.first_name === 'string' ? user.first_name : '',
      ...(typeof user.last_name === 'string' ? { last_name: user.last_name } : {}),
    }),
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

export type Members = ReturnType<typeof createMembers>;

export function createMembers({ api, ...deps }: ConfirmDeps & { api: MemberApi }) {
  const { botId, logger, redact, clock = systemClock } = deps;
  const confirmations = createConfirmations('member', { api, ...deps });

  const fieldsOf = ({ action, conversationId, chatId, uid, minutes }: MemberRequest) => ({
    action,
    conversationId,
    chatId,
    uid,
    ...(minutes === undefined ? {} : { minutes }),
  });

  /** 照要求执行，不重试 */
  async function execute(
    request: MemberRequest,
  ): Promise<{ ok: true; until?: Date } | ({ ok: false } & MemberFailure)> {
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
      const failure = memberFailureOf(error);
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
    const stop = confirmations.blocked(request);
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

    const identity = (id: string) => lookUp(() => api.member(chatId, id));
    const [own, target] = await Promise.all([identity(self), identity(uid)]);
    if (!own.ok) return own;
    // 只有管理员的身份里才有这一项
    if (own.found.can_restrict_members !== true) {
      return { ok: false, reason: 'no-rights', error: noRightsText };
    }
    if (!target.ok) return target;
    const { status } = target.found;
    if (status === 'creator' || status === 'administrator') {
      return { ok: false, reason: 'target-admin', error: targetAdminText };
    }
    // 移出、禁言、解除禁言会把已有的封禁也解除，等于没有人要求就放他进来。再封一次（改时长）、解除封禁照旧能做
    if (status === 'kicked' && action !== 'ban' && action !== 'unban') {
      return { ok: false, reason: 'target-banned', error: '对方已被封禁，未执行' };
    }
    signal.throwIfAborted();

    const who = describeMember(target.found, uid);
    if (action === 'unban' || action === 'unmute') return executeNow(request, who);
    return confirmations.ask(request, {
      line: `${verbs[action]} ${who}，${termsOf(request)}`,
      verb: verbs[action],
      fields: fieldsOf(request),
      run: () => confirmed(request),
    });
  }

  /** 要做的事的后半句 */
  function termsOf({ action, minutes }: MemberRequest): string {
    if (action === 'kick') return '之后可以再次加入';
    return minutes === undefined ? '永久' : durationText(minutes);
  }

  /** 解除封禁、解除禁言：能马上改回来，也不影响别人，不用点按钮 */
  async function executeNow(request: MemberRequest, who: string): Promise<MemberOutcome> {
    const stop = confirmations.blocked(request);
    if (stop) return { ok: false, reason: stop };
    const work = execute(request);
    confirmations.track(work.then(() => {}));
    const result = await work;
    if (result.ok) return { ok: true, text: `已${verbs[request.action]}：${who}` };
    return { ok: false, reason: result.kind, error: failureForModel(result) };
  }

  /** 点了「确认」：有时长的在后面写上到什么时候 */
  async function confirmed(request: MemberRequest) {
    const result = await execute(request);
    if (!result.ok) {
      const reason = result.kind === 'target-admin' ? '对方是群管理员' : failureForChat(result);
      return { ok: false as const, reason };
    }
    const { until } = result;
    const note = until && `，至 ${untilText(until, new Date(clock.now()))}`;
    return { ok: true as const, ...(note ? { note } : {}) };
  }

  return { manage, clicked: confirmations.clicked, close: confirmations.close };
}
