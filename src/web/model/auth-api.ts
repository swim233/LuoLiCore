/* 登录与账号的接口（面板这一边要的形状）：登录页、设置里的「账号」一组都经它。
   正式构建里是 model/auth-http.ts 的 HTTP 实现（核心服务的 /api/auth/*，浏览器的通行密钥那一半也在里面），main.tsx 装上；
   开发模式里是 dev/mock-auth.ts 的模拟，dev/index.ts 装上。
   出错一律抛 AuthError，带代号；面板按代号换成字（model/auth-rules.ts）。没装接口时一律当作连不上核心服务。 */

/** 一把通行密钥 */
export interface Passkey {
  id: string;
  name: string;
  /** 添加的时刻（毫秒） */
  createdAt: number;
  /** 最近一次用它登录的时刻；还没用过是 null */
  lastUsedAt: number | null;
}

/** 登录状态（GET /api/auth，不要登录） */
export interface AuthStatus {
  /** 带着有效的登录 */
  loggedIn: boolean;
  /** 设过密码 */
  passwordSet: boolean;
  /** 这个地址能用通行密钥（经 127.0.0.1 打开时不能，IP 不能当通行密钥绑的域名） */
  passkeyAvailable: boolean;
  /** 添加过通行密钥（至少有一把） */
  passkeyAdded: boolean;
}

/**
 * 出错的代号：
 * - wrong-password 密码错（登录、改密码、添加通行密钥前的那一次）；locked 同一个来源输错太多次被锁；paused 各来源合计输错太多次、密码登录整个暂停；
 * - no-password 还没设过密码；passkey-failed 通行密钥验证没过；cancelled 用户自己取消了浏览器的通行密钥弹窗（不提示）；
 * - exists 这台设备上已经有这个站点的通行密钥；failed 通行密钥添加失败（reason 是原因）；unreachable 连不上核心服务（含核心服务回的
 *   意料之外的状态）；unauthorized 要登录的接口回了 401（登录丢了，由会话层查了再定，界面不另写字）；
 * - rejected 核心服务没接受（改名不合规、这一把已经不在了），reason 是它给的原话，界面照写。
 */
export type AuthCode =
  | 'wrong-password'
  | 'locked'
  | 'paused'
  | 'no-password'
  | 'passkey-failed'
  | 'cancelled'
  | 'exists'
  | 'failed'
  | 'unreachable'
  | 'unauthorized'
  | 'rejected';

export class AuthError extends Error {
  constructor(
    readonly code: AuthCode,
    /** failed 时的原因；rejected 时核心服务给的原话 */
    readonly reason?: string,
  ) {
    super(code);
  }
}

export interface AuthApi {
  status(): Promise<AuthStatus>;
  /** 用密码登录。wrong-password、locked、paused、no-password、unreachable */
  loginPassword(password: string): Promise<void>;
  /** 用通行密钥登录（含浏览器的弹窗）。passkey-failed、cancelled、unreachable */
  loginPasskey(): Promise<void>;
  /**
   * 密码框的自动填充里列出通行密钥（浏览器的 conditional mediation，autofillSupported 为 true 时才起）：登录页打开时起一个，
   * 用户在自动填充里点了才有结果；signal 中止它（点了「使用通行密钥登录」、离开登录页）。结果同 loginPasskey；被中止、超时时抛 cancelled
   */
  loginPasskeyAutofill(signal: AbortSignal): Promise<void>;
  /** 浏览器能不能在密码框的自动填充里列出通行密钥（conditional mediation）；不能时不起 loginPasskeyAutofill */
  autofillSupported(): Promise<boolean>;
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
