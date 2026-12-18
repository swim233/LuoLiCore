import { formatTimeAt } from '@luoli/ui/controls';
import type { AuthCode, Passkey } from './auth-api';

/* 登录页和「账号」一组的纯逻辑：登录页上的提示怎么写、新密码查哪几条、通行密钥那一行的小字、出错的代号换成什么字。
   不碰界面和网络；状态在 auth.ts、account.ts，界面在 shell/LoginPage.tsx、widgets/settings/Account.tsx。字照 .grill/phase-9/final.md。 */

/** 登录页上的提示：密码错、同一来源被锁、密码登录整个暂停、通行密钥没过、还没设密码、登录被撤掉、连不上核心服务 */
export type LoginHint = 'wrong' | 'locked' | 'paused' | 'passkey' | 'unset' | 'expired' | 'down';

export const HINT_TEXT: Record<LoginHint, string> = {
  wrong: '密码错误',
  locked: '尝试次数过多，请稍后再试',
  paused: '密码登录已暂停，请使用通行密钥或稍后再试',
  passkey: '通行密钥验证失败',
  unset: '尚未设置密码，请在服务器上运行 pnpm passwd',
  expired: '登录已失效，请重新登录',
  down: '无法连接核心服务',
};

/** 出错的提示（红字、带图标）还是一句交代（登录失效、尚未设置密码：平常的字） */
export const hintIsError = (h: LoginHint): boolean => h !== 'unset' && h !== 'expired';

/** 密码登录的出错代号换成登录页上的提示；不在这几种里的（通行密钥的、取消的）是 null */
export function passwordHint(code: AuthCode): LoginHint | null {
  switch (code) {
    case 'wrong-password':
      return 'wrong';
    case 'locked':
      return 'locked';
    case 'paused':
      return 'paused';
    case 'no-password':
      return 'unset';
    case 'unreachable':
      return 'down';
    default:
      return null;
  }
}

/** 通行密钥登录的出错代号：用户自己取消的不提示（null） */
export function passkeyHint(code: AuthCode): LoginHint | null {
  switch (code) {
    case 'cancelled':
      return null;
    case 'unreachable':
      return 'down';
    default:
      return 'passkey';
  }
}

/* ---------- 修改密码 ---------- */

/** 新密码的最短长度（按码点数，不要求字符种类） */
export const PASSWORD_MIN = 12;

export type NewPasswordProblem = 'short' | 'mismatch';

export const NEW_PASSWORD_TEXT: Record<NewPasswordProblem, string> = {
  short: `新密码至少 ${PASSWORD_MIN} 个字符`,
  mismatch: '两次输入的新密码不一致',
};

/** 送之前面板自己查的两条：新密码够不够长、两次写得一样不一样（先查长度）。不过就不发请求 */
export function newPasswordProblem(next: string, confirm: string): NewPasswordProblem | null {
  if ([...next].length < PASSWORD_MIN) return 'short';
  return next === confirm ? null : 'mismatch';
}

/** 账号这一组里接口回的出错（改密码、添加通行密钥前的那一步密码）换成字：当前密码错、被锁、暂停、连不上；别的代号（不会在这里出现）是 null */
export function accountErrorText(code: AuthCode): string | null {
  switch (code) {
    case 'wrong-password':
      return '当前密码错误';
    case 'locked':
      return HINT_TEXT.locked;
    case 'paused':
      return HINT_TEXT.paused;
    case 'unreachable':
      return HINT_TEXT.down;
    default:
      return null;
  }
}

/* ---------- 通行密钥 ---------- */

/** 一行的小字：「添加于 12-18 15:42 · 最近使用 12-20 09:10」「添加于 … · 尚未使用」；时间照面板现有的带钟点的写法 */
export function passkeyMeta(
  pk: Pick<Passkey, 'createdAt' | 'lastUsedAt'>,
  now = Date.now(),
): string {
  const added = `添加于 ${formatTimeAt(pk.createdAt, now)}`;
  return pk.lastUsedAt === null
    ? `${added} · 尚未使用`
    : `${added} · 最近使用 ${formatTimeAt(pk.lastUsedAt, now)}`;
}

/** 添加没成功时列表下面的红字：设备上已经有了；别的失败写原因（没给原因时只写前半句）；用户自己取消的不提示（null） */
export function addPasskeyErrorText(code: AuthCode, reason?: string): string | null {
  switch (code) {
    case 'cancelled':
      return null;
    case 'exists':
      return '此设备已添加通行密钥';
    case 'unauthorized':
      return null;
    case 'unreachable':
      return HINT_TEXT.down;
    default:
      return reason ? `通行密钥添加失败：${reason}` : '通行密钥添加失败';
  }
}

/** 重命名后的名字：去掉首尾空白；空的、和原来一样的是 null（不用存） */
export function renamedTo(old: string, input: string): string | null {
  const name = input.trim();
  return name === '' || name === old ? null : name;
}
