import type { TelegramGroup, TelegramUser } from '../../server/types';
import { ApiError } from '../model/api';
import { AVATAR_SHAPES, mockAvatar } from './mock-avatars';

/* 模拟的 GET /api/telegram/users、/api/telegram/groups：名字、用户名、id 都是编的。各种情况都有：没有用户名、没有头像、
   名字很长、带 emoji、只私聊过、在几个群里都说过话、白名单外私聊过 bot、没有会话的群。地址里 ?users=many 是 600 人，
   ?users=fail、?groups=fail 是读取失败 */

/** 显示名、用户名（没有写空串）、在哪几个会话（按标题找） */
type Seed = [string, string, string];
const READ = '读书会';
const STAR = '星空观测站';
const BALL = '周末打球';
const PICS = '看图与资料';
const DM = '与 小雨 的私聊';

/** id 按次序从 700000001 起（第 8、9 个留给「没发过言」的两种，见 mock-settings.ts） */
const PEOPLE: Seed[] = [
  ['小雨', 'xiaoyu_rain', `${READ}/${DM}`],
  ['大刘', 'daliu_hoops', `${BALL}/${STAR}`],
  ['小明', 'xiaoming', `${READ}/${PICS}`],
  ['阿澈', '', `${READ}/${PICS}`],
  ['书虫', 'bookworm_2020', READ],
  ['观星人老周', 'stargazer_zhou', STAR],
  ['月亮不睡', '', STAR],
  ['胖虎', '', BALL],
  ['Lynn', 'lynn_w', `${STAR}/${READ}`],
  ['南风知我意', 'nanfeng', READ],
  ['🌙 mika', 'mikamika', `${STAR}/${PICS}`],
  ['Kaito', 'kaito_dev', PICS],
  ['一只很长很长名字的猫｜周一到周五不在线，周末才回消息', 'longlongcat', `${PICS}/${READ}`],
  ['Noah Fischer', 'nfischer', STAR],
  ['柠檬不酸', '', READ],
  ['Echo', 'echo_echo', `${PICS}/${BALL}`],
  ['周末早起困难户', 'zaoqi_kunnan', BALL],
  ['渡鸦', 'raven_du', `${STAR}/${READ}`],
  ['Ivy 🌿', 'ivy_leaf', PICS],
  ['三分球练习中', '', BALL],
  ['橘子汽水', 'orange_soda', `${READ}/${PICS}`],
  ['Rin', 'rin_0412', PICS],
  ['老张', '', `${BALL}/${STAR}`],
  ['银河系漫游', 'galaxy_walker', STAR],
];
const NO_SPEECH = 2;

/** 私聊过、没发过言的：显示名、用户名、几分钟前来的 */
const STRANGERS: [string, string, number][] = [
  ['阿北', 'abei_north', 2],
  ['Mori', '', 25],
  ['想问问这个机器人能不能帮忙看看论文排版的路人甲', 'paper_layout_helper_wanted', 180],
];
/** 发过言、也私聊过的（其中小雨已经在白名单里，不标） */
const ALSO_CONTACTED = ['小雨', 'Lynn'];

const strangerId = (i: number) => String(700000051 + i);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const idOf = (i: number) => String(700000001 + (i < 7 ? i : i + NO_SPEECH));

const mode = () => new URLSearchParams(location.search).get('users');

/** convId：按标题找模拟服务里的会话编号 */
export function mockTelegramUsers(convId: (title: string) => string | undefined): TelegramUser[] {
  if (mode() === 'fail') throw new ApiError('与核心服务的连接中断', 0);
  const make = ([name, username, where]: Seed, id: string, i: number): TelegramUser => ({
    id,
    name,
    ...(username ? { username: '@' + username } : {}),
    lastAt: new Date(Date.now() - i * i * 600_000).toISOString(),
    conversationIds: where.split('/').flatMap((t) => convId(t) ?? []),
  });
  const users = PEOPLE.map((p, i): TelegramUser => {
    const user = make(p, idOf(i), i);
    return ALSO_CONTACTED.includes(user.name) ? { ...user, contacted: true } : user;
  })
    .concat(
      STRANGERS.map(([name, username, minutes], i): TelegramUser => ({
        id: strangerId(i),
        name,
        ...(username ? { username: '@' + username } : {}),
        lastAt: ago(minutes),
        conversationIds: [],
        contacted: true,
      })),
    )
    .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
  if (mode() !== 'many') return users;
  return users.concat(
    Array.from({ length: 600 - PEOPLE.length }, (_, k) => {
      const [name, username, where] = PEOPLE[k % PEOPLE.length]!;
      const n = Math.floor(k / PEOPLE.length) + 2;
      return make(
        [`${name} ${n}`, username && `${username}_${n}`, where],
        String(700100001 + k),
        PEOPLE.length + k,
      );
    }),
  );
}

/** 没有会话的群：群名（空串是没记过，接口给 id）、id、几分钟前有动静 */
const QUIET_GROUPS: [string, string, number][] = [
  ['露营装备交流', '-1001234600001', 8],
  ['深夜食堂 🍜', '-1001234600002', 90],
  ['周末城市徒步与胶片摄影爱好者的不定期线下活动报名群', '-1001234600003', 600],
  ['', '-4123456789', 4000],
];

/** 模拟的 bot 所在的群：有会话的（convs 给）加没有会话的 */
export function mockTelegramGroups(
  convs: { id: string; chatId: string; title?: string; lastAt: string }[],
): TelegramGroup[] {
  if (new URLSearchParams(location.search).get('groups') === 'fail')
    throw new ApiError('与核心服务的连接中断', 0);
  return convs
    .map((c): TelegramGroup => ({
      id: c.chatId,
      name: c.title || c.chatId,
      lastAt: c.lastAt,
      conversationId: c.id,
    }))
    .concat(
      QUIET_GROUPS.map(([name, id, minutes]) => ({ id, name: name || id, lastAt: ago(minutes) })),
    )
    .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
}

/** 取了名单以后才有头像的（白名单外的人和没有会话的群，真服务也是这时才去取） */
export const lateAvatars = {
  users: (): [string, string][] => [
    [strangerId(0), mockAvatar(AVATAR_SHAPES[1]!)],
    [strangerId(2), mockAvatar(AVATAR_SHAPES[3]!)],
  ],
  groups: (): [string, string][] => [
    [QUIET_GROUPS[0]![1], mockAvatar(AVATAR_SHAPES[4]!)],
    [QUIET_GROUPS[1]![1], mockAvatar(AVATAR_SHAPES[0]!)],
  ],
};

/** 有头像的人：三个里两个有。图是现画的，形状轮着来，看得出不是同一张 */
export const mockUserAvatars = (): [string, string][] =>
  PEOPLE.flatMap((_, i): [string, string][] =>
    i % 3 === 2 ? [] : [[idOf(i), mockAvatar(AVATAR_SHAPES[i % AVATAR_SHAPES.length]!)]],
  );
