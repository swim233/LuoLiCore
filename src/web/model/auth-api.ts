/* 登录与账号的接口（面板这一边要的形状）：登录页、设置里的「账号」一组都经它。
   现在只有模拟的实现（dev/mock-auth.ts，开发模式里 dev/index.ts 装上）；接真的核心服务时照真接口写 HTTP 的那一份，形状可能随之改。
   出错一律抛 AuthError，带代号；面板按代号换成字（model/auth-rules.ts）。没装接口（正式构建里还没接）时一律当作连不上核心服务。 */

/** 一把通行密钥 */
export interface Passkey {
  id: string;
  name: string;
  /** 添加的时刻（毫秒） */
  createdAt: number;
  /** 最近一次用它登录的时刻；还没用过是 null */
  lastUsedAt: number | null;
}

/** 登录状态：登录着没有、设过密码没有 */
export interface AuthStatus {
  loggedIn: boolean;
  passwordSet: boolean;
}

/**
 * 出错的代号：
 * - wrong-password 密码错（登录、改密码、添加通行密钥前的那一次）；locked 同一个来源输错太多次被锁；paused 各来源合计输错太多次、密码登录整个暂停；
 * - unset 还没设过密码；passkey-failed 通行密钥验证没过；cancelled 用户自己取消了浏览器的通行密钥弹窗（不提示）；
 * - exists 这台设备上已经有这个站点的通行密钥；failed 通行密钥添加失败（reason 是原因）；unreachable 连不上核心服务。
 */
export type AuthCode =
  | 'wrong-password'
  | 'locked'
  | 'paused'
  | 'unset'
  | 'passkey-failed'
  | 'cancelled'
  | 'exists'
  | 'failed'
  | 'unreachable';

export class AuthError extends Error {
  constructor(
    readonly code: AuthCode,
    /** failed 时的原因 */
    readonly reason?: string,
  ) {
    super(code);
  }
}

export interface AuthApi {
  status(): Promise<AuthStatus>;
  /** 用密码登录。wrong-password、locked、paused、unset、unreachable */
  loginPassword(password: string): Promise<void>;
  /** 用通行密钥登录（含浏览器的弹窗）。passkey-failed、cancelled、unreachable */
  loginPasskey(): Promise<void>;
  /** 退出登录（只退当前这一台） */
  logout(): Promise<void>;
  /** 改密码；成功后别的设备都退出登录。wrong-password、locked、paused、unreachable */
  changePassword(current: string, next: string): Promise<void>;
  passkeys(): Promise<Passkey[]>;
  /**
   * 添加通行密钥：先验当前密码，密码对了调 onPasswordOk（面板收起输入密码的小对话框），再走浏览器的通行密钥流程。
   * wrong-password、locked、paused（这三个在密码这一步）；exists、cancelled、failed（浏览器这一步）；unreachable
   */
  addPasskey(password: string, onPasswordOk: () => void): Promise<Passkey>;
  renamePasskey(id: string, name: string): Promise<Passkey>;
  deletePasskey(id: string): Promise<void>;
}

let current: AuthApi | null = null;
export function setAuthApi(api: AuthApi) {
  current = api;
}
export function authApi(): AuthApi {
  if (!current) throw new AuthError('unreachable');
  return current;
}
