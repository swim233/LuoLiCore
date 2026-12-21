import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { Logger } from '../../core/index.js';
import { invalid } from '../api.js';
import { limitBody } from '../body-limit.js';
import type { ConnectionWatch } from '../events.js';
import type {
  AuthErrorCode,
  AuthErrorResponse,
  AuthStatus,
  ErrorResponse,
  LoginRequest,
  PasswordChangeRequest,
  PasswordChangeResponse,
} from '../types.js';
import { newToken, sameToken, tokenHashOf } from './cli-token.js';
import type { AppEnv, Credential } from './context.js';
import { createLimiter, type Blocked } from './limiter.js';
import { createPasskeyRoutes } from './passkeys.js';
import { hashPassword, passwordLongEnough, verifyPassword } from './password.js';
import type { AuthStore, LoginRecord } from './store.js';

// 核心服务的登录（ADR-0034）：除了查登录状态、登录（密码、通行密钥）和页面文件，接口都要登录。认两种凭证：浏览器里
// 登录的 cookie，CLI 的令牌（Authorization: Bearer）

/** 登录多久没用就过期（每次用都顺延） */
export const loginIdleMs = 30 * 24 * 60 * 60_000;

/** 最近一次使用最多隔这么久写一次库，同时重发 cookie 的 Max-Age（顺延） */
export const touchEveryMs = 60 * 60_000;

/** 开着的 SSE 连接隔这么久重查一次它的登录，没了就断开 */
export const sseRecheckMs = 60_000;

/** 登录的 cookie 的名字：本机 http 的；经公网地址来的（https）前面加 __Host- */
export const loginCookie = 'luoli_login';

/** 登录时记下的 User-Agent 最多这么多个字符 */
const maxUserAgentChars = 256;

/** 登录接口的请求体最多多少字节 */
const maxAuthBody = 16 * 1024;

/**
 * 登录通知的事件：登录成功（密码、通行密钥；通行密钥的带它的名字）、IP 被锁、合计那一道停下、改密码、添加和删除
 * 通行密钥。被锁、停下只在那一刻有一次，锁着期间再试不重复。退出登录不算
 */
export type AuthEvent =
  | { kind: 'login'; method: 'password'; ip: string; userAgent: string }
  | { kind: 'login'; method: 'passkey'; passkey: string; ip: string; userAgent: string }
  | { kind: 'locked'; ip: string; until: Date }
  | { kind: 'paused'; until: Date }
  | { kind: 'password-changed'; ip: string; userAgent: string }
  | { kind: 'passkey-added'; passkey: string; ip: string; userAgent: string }
  | { kind: 'passkey-deleted'; passkey: string; ip: string; userAgent: string };

/** 接口出错时给的字（面板显示，用户审过，见 docs/behavior/server.md「登录」） */
const texts = {
  noPassword: '尚未设置密码，请在服务器上运行 pnpm passwd',
  wrongPassword: '密码错误',
  wrongCurrent: '当前密码错误',
  locked: '尝试次数过多，请稍后再试',
  paused: '密码登录已暂停，请使用通行密钥或稍后再试',
  tooShort: '新密码至少 12 个字符',
  changed: '密码已修改，其他设备已退出登录',
} as const;

/** 不要登录的接口：方法加路径 */
const publicRoutes = new Set([
  'GET /api/auth',
  'HEAD /api/auth',
  'POST /api/auth/login',
  'POST /api/auth/login/passkey/options',
  'POST /api/auth/login/passkey',
]);

export type Auth = ReturnType<typeof createAuth>;

/** 接口出错：{ error, code } */
export type Fail = (
  c: Context<AppEnv>,
  status: 400 | 401 | 403 | 404 | 409 | 429,
  code: AuthErrorCode,
  error: string,
) => Response;

/**
 * 登录的那一套：挡在路由前面的一层（guard）、/api/auth 下的接口（routes，挂在 /api 下；通行密钥的那几个见
 * passkeys.ts）、SSE 的重查（watchOf）。密码、登录、通行密钥都在 web.db（store），每次请求现查。失败限速在内存里
 * （见 limiter.ts）；验密码一次只验一个（排队），并发的猜测也逃不过计数，scrypt 的内存也不会叠起来。now 是「现在」，
 * 测试里用假时钟
 */
export function createAuth({
  store,
  cliToken,
  logger,
  assistantName,
  webName,
  now = () => new Date(),
  notify,
  recheckMs = sseRecheckMs,
}: {
  store: AuthStore;
  /** 这次启动的 CLI 令牌 */
  cliToken: string;
  logger: Logger;
  /** 助手此刻的名字（LUOLI_NAME）：通行密钥的选项里给浏览器的站点名称 */
  assistantName: () => string;
  /**
   * 网页会话的发言人名称此刻的值（LUOLI_WEB_NAME）：添加通行密钥时给浏览器的账号名（存在设备上，以后改了也不跟着变）
   */
  webName: () => string;
  now?: () => Date;
  /** 登录通知；它自己不等发送，出错只记日志 */
  notify?: (event: AuthEvent) => void;
  /** SSE 重查的间隔（测试里改短） */
  recheckMs?: number;
}) {
  const limiter = createLimiter(() => now().getTime());
  const revokedListeners = new Set<() => void>();

  // 启动时清一次过期的登录
  store.removeIdle(new Date(now().getTime() - loginIdleMs));

  /** 验密码排成一串：一次只验一个 */
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  function emit(event: AuthEvent): void {
    if (!notify) return;
    try {
      notify(event);
    } catch (error) {
      logger.error({ error: (error as Error).message, kind: event.kind }, 'auth.notify_failed');
    }
  }

  /** 本进程里撤掉了登录：SSE 马上重查 */
  function revoked(): void {
    for (const listener of revokedListeners) listener();
  }

  const cookieName = (https: boolean) => (https ? `__Host-${loginCookie}` : loginCookie);

  function writeCookie(c: Context<AppEnv>, token: string): void {
    const https = c.get('https');
    setCookie(c, cookieName(https), token, {
      httpOnly: true,
      sameSite: 'Strict',
      path: '/',
      maxAge: loginIdleMs / 1000,
      secure: https,
    });
  }

  function clearCookie(c: Context<AppEnv>): void {
    const https = c.get('https');
    deleteCookie(c, cookieName(https), {
      path: '/',
      secure: https,
      httpOnly: true,
      sameSite: 'Strict',
    });
  }

  /** 登录还在、没过期 */
  function alive(tokenHash: string): boolean {
    const login = store.login(tokenHash);
    return login !== undefined && now().getTime() - login.usedAt.getTime() < loginIdleMs;
  }

  /**
   * 认这次请求的凭证：CLI 的令牌，或者登录的 cookie（现查库；过期的删掉；该顺延时记下使用时间，renew 是要重发的
   * cookie 的值）。都没有或不对时 stale 说明带了认不出的 cookie（回的时候清掉）
   */
  function authenticate(c: Context<AppEnv>): {
    credential?: Credential;
    renew?: string;
    stale?: boolean;
  } {
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(c.req.header('authorization') ?? '')?.[1];
    if (bearer !== undefined && sameToken(bearer, cliToken)) return { credential: { kind: 'cli' } };
    const token = getCookie(c, cookieName(c.get('https')));
    if (!token) return {};
    const tokenHash = tokenHashOf(token);
    const login = store.login(tokenHash);
    if (!login) return { stale: true };
    const at = now();
    const idle = at.getTime() - login.usedAt.getTime();
    if (idle >= loginIdleMs) {
      store.removeLogin(tokenHash);
      return { stale: true };
    }
    const credential: Credential = { kind: 'login', tokenHash, method: login.method };
    if (idle < touchEveryMs) return { credential };
    store.touchLogin(tokenHash, at);
    return { credential, renew: token };
  }

  /** 被挡住了：429，带 Retry-After（秒） */
  function blockedResponse(c: Context<AppEnv>, blocked: Blocked) {
    const seconds = Math.max(1, Math.ceil((blocked.until.getTime() - now().getTime()) / 1000));
    c.header('Retry-After', String(seconds));
    return blocked.reason === 'ip'
      ? fail(c, 429, 'locked', texts.locked)
      : fail(c, 429, 'paused', texts.paused);
  }

  const fail: Fail = (c, status, code, error) => c.json<AuthErrorResponse>({ error, code }, status);

  /**
   * 密码错了一次（登录时、改密码时的当前密码、添加通行密钥前的当前密码）：记进限速，记日志；这一次让 IP 被锁、让合计
   * 那一道停下时各通知一次，回 429，不然回密码错（登录时 401，别的 403：面板把 401 当成登录失效）
   */
  function wrongPassword(c: Context<AppEnv>, during: 'login' | 'change' | 'passkey') {
    const ip = c.get('ip');
    const { locked, paused } = limiter.fail(ip);
    logger.warn({ ip, method: 'password', during }, 'auth.password_wrong');
    if (locked) {
      logger.warn({ ip, until: locked.toISOString() }, 'auth.locked');
      emit({ kind: 'locked', ip, until: locked });
    }
    if (paused) {
      logger.warn({ until: paused.toISOString() }, 'auth.paused');
      emit({ kind: 'paused', until: paused });
    }
    const blocked = limiter.check(ip);
    if (blocked) return blockedResponse(c, blocked);
    return during === 'login'
      ? fail(c, 401, 'wrong-password', texts.wrongPassword)
      : fail(c, 403, 'wrong-password', texts.wrongCurrent);
  }

  /**
   * 验一次密码（排在验密码的那一串里）：被锁、停了时 429，没设过密码 409，错了见 wrongPassword；对了清掉这个 IP 的
   * 计数，接着在同一串里做 then（不会和别的验密码、改密码交错）
   */
  function withPassword(
    c: Context<AppEnv>,
    password: string,
    during: 'login' | 'change' | 'passkey',
    then: () => Promise<Response> | Response,
  ): Promise<Response> {
    const ip = c.get('ip');
    return serial(async () => {
      // 排队期间可能被锁了、密码被换了
      const blocked = limiter.check(ip);
      if (blocked) return blockedResponse(c, blocked);
      const stored = store.passwordHash();
      if (stored === undefined) return fail(c, 409, 'no-password', texts.noPassword);
      if (!(await verifyPassword(password, stored))) return wrongPassword(c, during);
      limiter.succeed(ip);
      return then();
    });
  }

  const userAgentOf = (c: Context<AppEnv>) =>
    [...(c.req.header('user-agent') ?? '')].slice(0, maxUserAgentChars).join('');

  /**
   * 登录成功：这个浏览器原来的登录（重新登录）换掉，建一个新的，发 cookie，记日志、通知
   */
  function startLogin(
    c: Context<AppEnv>,
    how: { method: 'password' } | { method: 'passkey'; passkeyId: string; passkey: string },
  ): void {
    const ip = c.get('ip');
    const previous = getCookie(c, cookieName(c.get('https')));
    if (previous) store.removeLogin(tokenHashOf(previous));
    const token = newToken();
    const at = now();
    const userAgent = userAgentOf(c);
    store.addLogin({
      tokenHash: tokenHashOf(token),
      method: how.method,
      ...(how.method === 'passkey' ? { passkeyId: how.passkeyId } : {}),
      createdAt: at,
      usedAt: at,
      ip,
      userAgent,
    });
    writeCookie(c, token);
    logger.info({ ip, method: how.method }, 'auth.login');
    emit(
      how.method === 'passkey'
        ? { kind: 'login', method: 'passkey', passkey: how.passkey, ip, userAgent }
        : { kind: 'login', method: 'password', ip, userAgent },
    );
  }

  const tooLarge = limitBody(maxAuthBody, () =>
    Response.json({ error: '请求体太大' } satisfies ErrorResponse, { status: 413 }),
  );
  const loginBody = z.object({ password: z.string() }) satisfies z.ZodType<LoginRequest>;
  const changeBody = z.object({
    currentPassword: z.string(),
    newPassword: z.string(),
  }) satisfies z.ZodType<PasswordChangeRequest>;
  const bodyOf = (c: Context<AppEnv>) => c.req.json().catch(() => undefined);

  const passkeyRoutes = createPasskeyRoutes({
    store,
    logger,
    now,
    assistantName,
    webName,
    tooLarge,
    fail,
    withPassword,
    blocked: (c) => {
      const blocked = limiter.check(c.get('ip'));
      return blocked && blockedResponse(c, blocked);
    },
    startLogin,
    userAgentOf,
    emit,
    revoked,
    clearCookie,
  });

  const routes = new Hono<AppEnv>()
    .get('/auth', (c) => {
      const { credential, renew, stale } = authenticate(c);
      if (renew !== undefined) writeCookie(c, renew);
      else if (stale) clearCookie(c);
      return c.json<AuthStatus>({
        loggedIn: credential !== undefined,
        passwordSet: store.passwordHash() !== undefined,
        passkeyAvailable: c.get('site').rpId !== undefined,
        passkeyAdded: store.passkeys().length > 0,
      });
    })
    .post('/auth/login', tooLarge, async (c) => {
      const ip = c.get('ip');
      if (store.passwordHash() === undefined) return fail(c, 409, 'no-password', texts.noPassword);
      const blocked = limiter.check(ip);
      if (blocked) return blockedResponse(c, blocked);
      const body = loginBody.safeParse(await bodyOf(c));
      if (!body.success) return invalid(body, c)!;
      return withPassword(c, body.data.password, 'login', () => {
        startLogin(c, { method: 'password' });
        return c.body(null, 204);
      });
    })
    .post('/auth/logout', (c) => {
      const credential = c.get('credential');
      if (credential?.kind === 'login' && store.removeLogin(credential.tokenHash)) {
        logger.info({ ip: c.get('ip'), method: credential.method }, 'auth.logout');
        revoked();
      }
      clearCookie(c);
      return c.body(null, 204);
    })
    .post('/auth/password', tooLarge, async (c) => {
      const ip = c.get('ip');
      const blocked = limiter.check(ip);
      if (blocked) return blockedResponse(c, blocked);
      const body = changeBody.safeParse(await bodyOf(c));
      if (!body.success) return invalid(body, c)!;
      if (!passwordLongEnough(body.data.newPassword)) {
        return fail(c, 400, 'too-short', texts.tooShort);
      }
      const credential = c.get('credential');
      return withPassword(c, body.data.currentPassword, 'change', async () => {
        const hash = await hashPassword(body.data.newPassword);
        const at = now();
        const userAgent = userAgentOf(c);
        // 别的登录都删掉；当前这个浏览器换一个新的登录（令牌换新的，被拷走的旧 cookie 跟着作废，用旧令牌连着的 SSE
        // 也断开），方式照旧。CLI 的令牌不是登录，全部删掉
        const current =
          credential?.kind === 'login' ? store.login(credential.tokenHash) : undefined;
        const token = current ? newToken() : undefined;
        const replacement: LoginRecord | undefined =
          current && token
            ? {
                tokenHash: tokenHashOf(token),
                method: current.method,
                ...(current.passkeyId === undefined ? {} : { passkeyId: current.passkeyId }),
                createdAt: at,
                usedAt: at,
                ip,
                userAgent,
              }
            : undefined;
        store.setPassword(hash, at, replacement);
        if (token) writeCookie(c, token);
        logger.info({ ip }, 'auth.password_changed');
        emit({ kind: 'password-changed', ip, userAgent });
        revoked();
        return c.json<PasswordChangeResponse>({ message: texts.changed });
      });
    })
    .route('/auth', passkeyRoutes);

  /**
   * 挡在路由前面的一层（在访问控制之后）。不要登录的：页面文件（/api 以外的 GET、HEAD）、查登录状态、登录（密码、
   * 通行密钥）；别的一律要登录，不认识的 /api/* 也是先要登录再 404（没登录时不透露有没有这个接口）。没登录 401；带了
   * 认不出的 cookie 时顺手清掉它。该顺延时在响应上重发 cookie（处理完以后：退出登录、改密码这样删掉了这个登录的，
   * 不重发）
   */
  const guard: MiddlewareHandler<AppEnv> = async (c, next) => {
    const { method, path } = c.req;
    const api = path === '/api' || path.startsWith('/api/');
    if (!api && (method === 'GET' || method === 'HEAD')) return next();
    if (publicRoutes.has(`${method} ${path}`)) return next();
    const { credential, renew, stale } = authenticate(c);
    if (!credential) {
      if (stale) clearCookie(c);
      return c.json<ErrorResponse>({ error: '未登录' }, 401);
    }
    c.set('credential', credential);
    await next();
    if (renew !== undefined && credential.kind === 'login' && store.login(credential.tokenHash)) {
      writeCookie(c, renew);
    }
  };

  return {
    guard,
    routes,
    /**
     * SSE 的连接要的重查：cookie 登录的每 recheckMs 查一次它还在不在、过没过期；CLI 令牌连的不查（令牌只在核心服务
     * 重启时换）。改密码时连发起的这个浏览器用旧令牌连着的也断开：服务端分不出它和拷走同一个 cookie 的人，本人的
     * 面板带着改密码响应里的新 cookie 重连
     */
    watchOf(c: Context<AppEnv>): ConnectionWatch | undefined {
      const credential = c.get('credential');
      if (credential?.kind !== 'login') return undefined;
      const { tokenHash } = credential;
      return { valid: () => alive(tokenHash), every: recheckMs };
    },
    /** 本进程里撤掉了登录（改密码、退出登录、删除通行密钥）时调用 listener（SSE 马上重查）；返回取消订阅 */
    onRevoked(listener: () => void): () => void {
      revokedListeners.add(listener);
      return () => revokedListeners.delete(listener);
    },
  };
}
