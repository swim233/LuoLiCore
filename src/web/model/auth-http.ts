import type {
  AuthErrorCode,
  PasskeyAddOptionsRequest,
  PasskeyCreationOptions,
  PasskeyItem,
  PasskeyRenameRequest,
  PasskeyRequestOptions,
  PasskeysResponse,
  PasswordChangeRequest,
  LoginRequest,
} from '../../server/types';
import { AuthError } from './auth-api';
import type { AuthApi, AuthCode, AuthStatus, Passkey } from './auth-api';
import { holdChecks, loginMaybeLost } from './guard';

/* 登录与账号的接口，正式构建用的 HTTP 实现（核心服务的 /api/auth/*，类型在 src/server/types.ts，规矩在 docs/behavior/server.md「登录」「通行密钥」）。
   - 出错换成 model/auth-api.ts 的 AuthError 代号；核心服务回了意料之外的状态（含 5xx、被访问控制拒绝）一律当连不上；
   - 要登录的接口回 401 时报警（guard.ts，会话层查一次再定回不回登录页）并抛 unauthorized；登录的两个接口、GET /api/auth 的 401 是它们自己的意思，不报警；
   - 浏览器的通行密钥那一半（navigator.credentials）也在这里：选项和结果的 JSON 来回换用浏览器自带的
     PublicKeyCredential.parse…OptionsFromJSON 和 credential.toJSON()，不自己做 base64url；
   - 改密码、删通行密钥会让这一次登录的 cookie 换掉或作废，进行时登记（guard.ts 的 holdChecks），会话层查登录状态前先等它们结束。 */

interface Reply {
  status: number;
  body: unknown;
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  needsLogin = false,
): Promise<Reply> {
  let res: Response;
  try {
    res = await fetch(
      path,
      method === 'GET'
        ? undefined
        : {
            method,
            // GET、HEAD 以外必须带 Content-Type: application/json（访问控制），没有请求体的也写 {}
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body ?? {}),
          },
    );
  } catch {
    throw new AuthError('unreachable');
  }
  let parsed: unknown;
  if (res.status !== 204) {
    try {
      parsed = await res.json();
    } catch {
      parsed = undefined;
    }
  }
  if (needsLogin && res.status === 401) {
    loginMaybeLost();
    throw new AuthError('unauthorized');
  }
  return { status: res.status, body: parsed };
}

/** 核心服务出错时带的代号和原话（AuthErrorResponse） */
function errorOf(r: Reply): { code?: AuthErrorCode; error?: string } {
  const b = r.body as { code?: unknown; error?: unknown } | undefined;
  return {
    code: typeof b?.code === 'string' ? (b.code as AuthErrorCode) : undefined,
    error: typeof b?.error === 'string' ? b.error : undefined,
  };
}

/** 429：被锁（locked）还是密码登录整个停了（paused） */
const limited = (r: Reply): AuthCode => (errorOf(r).code === 'paused' ? 'paused' : 'locked');

/** 意料之外的状态：当连不上核心服务 */
const unexpected = () => new AuthError('unreachable');

function toPasskey(p: PasskeyItem): Passkey {
  return {
    id: p.id,
    name: p.name,
    createdAt: Date.parse(p.createdAt),
    lastUsedAt: p.usedAt ? Date.parse(p.usedAt) : null,
  };
}

/* ---------- 浏览器的通行密钥 ---------- */

const hasGet = () =>
  typeof PublicKeyCredential !== 'undefined' &&
  typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function';
const hasCreate = () =>
  typeof PublicKeyCredential !== 'undefined' &&
  typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function';

const domName = (e: unknown): string | undefined =>
  e instanceof DOMException || (e instanceof Error && 'name' in e) ? e.name : undefined;

/** 用户自己取消（关了弹窗、拒绝、超时、被中止）：浏览器给的是 NotAllowedError 或 AbortError */
const isCancel = (e: unknown) => domName(e) === 'NotAllowedError' || domName(e) === 'AbortError';

/** 弹出浏览器的通行密钥选择（conditional 时是密码框的自动填充），返回交给核心服务的 JSON；取消抛 cancelled，别的失败抛 passkey-failed */
async function getAssertion(
  options: PasskeyRequestOptions,
  mediation?: 'conditional',
  signal?: AbortSignal,
): Promise<unknown> {
  if (!hasGet()) throw new AuthError('passkey-failed');
  try {
    const cred = await navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(
        options as PublicKeyCredentialRequestOptionsJSON,
      ),
      ...(mediation ? { mediation } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!cred) throw new AuthError('cancelled');
    return (cred as PublicKeyCredential).toJSON();
  } catch (e) {
    if (e instanceof AuthError) throw e;
    throw new AuthError(isCancel(e) ? 'cancelled' : 'passkey-failed');
  }
}

/** 通行密钥登录：取选项 → 浏览器验证 → 交给核心服务；成功后核心服务已经种好了 cookie */
async function passkeyLogin(mediation?: 'conditional', signal?: AbortSignal): Promise<void> {
  const opts = await call('POST', '/api/auth/login/passkey/options', {});
  if (opts.status === 400) throw new AuthError('passkey-failed');
  if (opts.status !== 200) throw unexpected();
  const credential = await getAssertion(opts.body as PasskeyRequestOptions, mediation, signal);
  const r = await call('POST', '/api/auth/login/passkey', credential);
  if (r.status === 204) return;
  if (r.status === 401 || r.status === 400) throw new AuthError('passkey-failed');
  throw unexpected();
}

/** 浏览器创建通行密钥：设备上已经有了抛 exists（InvalidStateError），用户取消抛 cancelled，别的抛 failed 带浏览器给的原因 */
async function createCredential(options: PasskeyCreationOptions): Promise<unknown> {
  if (!hasCreate()) throw new AuthError('failed');
  try {
    const cred = await navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(
        options as PublicKeyCredentialCreationOptionsJSON,
      ),
    });
    if (!cred) throw new AuthError('cancelled');
    return (cred as PublicKeyCredential).toJSON();
  } catch (e) {
    if (e instanceof AuthError) throw e;
    if (domName(e) === 'InvalidStateError') throw new AuthError('exists');
    if (isCancel(e)) throw new AuthError('cancelled');
    throw new AuthError('failed', e instanceof Error && e.message ? e.message : undefined);
  }
}

/* ---------- 接口 ---------- */

export const httpAuth: AuthApi = {
  async status(): Promise<AuthStatus> {
    const r = await call('GET', '/api/auth');
    const b = r.body as Partial<AuthStatus> | undefined;
    if (r.status !== 200 || typeof b?.loggedIn !== 'boolean') throw unexpected();
    return {
      loggedIn: b.loggedIn,
      passwordSet: b.passwordSet === true,
      passkeyAvailable: b.passkeyAvailable === true,
      passkeyAdded: b.passkeyAdded === true,
    };
  },

  async loginPassword(password) {
    const body: LoginRequest = { password };
    const r = await call('POST', '/api/auth/login', body);
    if (r.status === 204) return;
    if (r.status === 401) throw new AuthError('wrong-password');
    if (r.status === 409) throw new AuthError('no-password');
    if (r.status === 429) throw new AuthError(limited(r));
    throw unexpected();
  },

  loginPasskey: () => passkeyLogin(),

  async autofillSupported() {
    try {
      return (
        hasGet() &&
        typeof PublicKeyCredential.isConditionalMediationAvailable === 'function' &&
        (await PublicKeyCredential.isConditionalMediationAvailable())
      );
    } catch {
      return false;
    }
  },

  loginPasskeyAutofill: (signal) => passkeyLogin('conditional', signal),

  async logout() {
    const r = await call('POST', '/api/auth/logout', {});
    // 204 是退出了；401 是本来就没登录（别处退的、已失效），照样当退出了
    if (r.status === 204 || r.status === 401) return;
    throw unexpected();
  },

  changePassword(current, next) {
    const body: PasswordChangeRequest = { currentPassword: current, newPassword: next };
    return holdChecks(
      (async () => {
        const r = await call('POST', '/api/auth/password', body, true);
        if (r.status === 200) return;
        if (r.status === 403) throw new AuthError('wrong-password');
        if (r.status === 429) throw new AuthError(limited(r));
        if (r.status === 400 && errorOf(r).code === 'too-short')
          throw new AuthError('rejected', errorOf(r).error);
        throw unexpected();
      })(),
    );
  },

  async passkeys() {
    const r = await call('GET', '/api/auth/passkeys', undefined, true);
    const list = (r.body as Partial<PasskeysResponse> | undefined)?.passkeys;
    if (r.status !== 200 || !Array.isArray(list)) throw unexpected();
    return list.map(toPasskey);
  },

  async addPasskey(password, onPasswordOk) {
    const ask: PasskeyAddOptionsRequest = { currentPassword: password };
    const opts = await call('POST', '/api/auth/passkeys/options', ask, true);
    if (opts.status === 403) throw new AuthError('wrong-password');
    if (opts.status === 429) throw new AuthError(limited(opts));
    // 这个地址用不了通行密钥（界面本来就不出钮，只有手工调接口才会到这里）
    if (opts.status === 400) throw new AuthError('rejected', errorOf(opts).error);
    if (opts.status !== 200) throw unexpected();
    onPasswordOk();
    const credential = await createCredential(opts.body as PasskeyCreationOptions);
    const r = await call('POST', '/api/auth/passkeys', credential, true);
    if (r.status === 201) return toPasskey(r.body as PasskeyItem);
    if (r.status === 400) throw new AuthError('failed');
    throw unexpected();
  },

  async renamePasskey(id, name) {
    const body: PasskeyRenameRequest = { name };
    const r = await call('PATCH', `/api/auth/passkeys/${encodeURIComponent(id)}`, body, true);
    if (r.status === 200) return toPasskey(r.body as PasskeyItem);
    if (r.status === 400 || r.status === 404) throw new AuthError('rejected', errorOf(r).error);
    throw unexpected();
  },

  deletePasskey(id) {
    return holdChecks(
      (async () => {
        const r = await call('DELETE', `/api/auth/passkeys/${encodeURIComponent(id)}`, {}, true);
        if (r.status === 204) return;
        if (r.status === 404) throw new AuthError('rejected', errorOf(r).error);
        throw unexpected();
      })(),
    );
  },
};
