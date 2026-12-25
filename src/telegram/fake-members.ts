import type { TelegramUser } from '@chat-adapter/telegram';
import type { SendFailure } from './fake-api.js';

/* 假的 Bot API 里群成员的那几个方法（getChatMember、banChatMember、unbanChatMember、restrictChatMember）：记着每个群里
   每个人的身份，照官方文档的规矩拒收、改身份。拒收的说明照 Bot API 服务端的写法。
   封禁、禁言的时限短于 30 秒、长于 366 天的算永久（until_date 是 0），到时间自己解除。 */

/** ChatMember（只有用得到的几项，权限的各项照原样放在上面） */
export type FakeMember = {
  user: TelegramUser;
  status: 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked';
  until_date?: number;
  [field: string]: unknown;
};

type Answer = { result: unknown } | { failure: SendFailure };

const reject = (description: string): Answer => ({
  failure: { status: 400, description: `Bad Request: ${description}` },
});

/** 超级群的 id 是 -100 后面接 10 位以上的数 */
export const isSupergroupId = (chatId: number) => chatId < -1_000_000_000_000;

const memberMethods = new Set([
  'getChatMember',
  'banChatMember',
  'unbanChatMember',
  'restrictChatMember',
]);

/** botId 是 bot 自己的用户 id */
export function createFakeMembers(botId: number) {
  const chats = new Map<number, Map<number, FakeMember>>();
  let now = () => Date.now();

  /** 一个人此刻的身份：到了时限的封禁、禁言自己解除 */
  function current(chatId: number, userId: number): FakeMember | undefined {
    const member = chats.get(chatId)?.get(userId);
    if (member?.until_date && member.until_date * 1000 <= now()) {
      const { user, status } = member;
      const next: FakeMember = { user, status: status === 'kicked' ? 'left' : 'member' };
      chats.get(chatId)!.set(userId, next);
      return next;
    }
    return member;
  }

  function set(chatId: number, member: FakeMember): void {
    chats.set(chatId, (chats.get(chatId) ?? new Map()).set(member.user.id, member));
  }

  function untilOf(value: unknown): number {
    const left = Number(value ?? 0) - now() / 1000;
    return left < 30 || left > 366 * 86_400 ? 0 : Number(value);
  }

  return {
    /** 是不是这几个方法 */
    has: (method: string) => memberMethods.has(method),

    handle(method: string, body: Record<string, unknown>): Answer {
      const chatId = Number(body.chat_id);
      const userId = body.user_id;
      if (!chats.has(chatId)) return reject('chat not found');
      if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
        return reject('invalid user_id specified');
      }
      const target = current(chatId, userId);
      if (!target) return reject('user not found');
      if (method === 'getChatMember') return { result: target };

      if (method === 'restrictChatMember' && !isSupergroupId(chatId)) {
        return reject('method is available only for supergroups');
      }
      if (method === 'unbanChatMember' && !isSupergroupId(chatId)) {
        return reject('method is available for supergroup and channel chats only');
      }
      if (userId === botId) return reject("can't restrict self");
      const bot = current(chatId, botId);
      if (bot?.status !== 'administrator' || bot.can_restrict_members !== true) {
        return reject('not enough rights to restrict/unrestrict chat member');
      }
      if (target.status === 'creator') return reject("can't remove chat owner");
      if (target.status === 'administrator') return reject('user is an administrator of the chat');

      const { user } = target;
      if (method === 'banChatMember') {
        // 普通群里只是移出去，随时能再加入
        if (isSupergroupId(chatId)) {
          set(chatId, { user, status: 'kicked', until_date: untilOf(body.until_date) });
        } else set(chatId, { user, status: 'left' });
      } else if (method === 'unbanChatMember') {
        // 不带 only_if_banned 时，在群里的人会被移出去
        if (target.status === 'kicked' || body.only_if_banned !== true) {
          set(chatId, { user, status: 'left' });
        }
      } else {
        // 封禁和限制是同一个身份：对被封禁的人限制、解除限制，封禁就没有了
        const outside = target.status === 'kicked' || target.status === 'left';
        const permissions = (body.permissions ?? {}) as Record<string, boolean>;
        const lifted = liftedBy.every((name) => permissions[name] === true);
        set(
          chatId,
          lifted
            ? { user, status: outside ? 'left' : 'member' }
            : {
                user,
                status: 'restricted',
                until_date: untilOf(body.until_date),
                ...permissions,
              },
        );
      }
      return { result: true };
    },

    /** 登记群里的一个人（没登记过的群、人，这几个方法都拒收） */
    set,
    /** 一个人此刻的身份 */
    get: current,
    /** 登记过这个群 */
    knows: (chatId: number) => chats.has(chatId),
    /** 算时限用的时钟；默认是真的 */
    useClock(clock: () => number) {
      now = clock;
    },
  };
}

/** 全部是 true 才算解除限制（ChatPermissions 的各项） */
const liftedBy = [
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
  'can_change_info',
  'can_invite_users',
  'can_pin_messages',
  'can_manage_topics',
];
