import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError } from './auth-api';
import { httpAuth } from './auth-http';
import { heldChecks, setLoginCheck } from './guard';

/* 登录与账号的 HTTP 实现：核心服务回的状态和代号换成面板的代号、要登录的接口回 401 时报警、浏览器的通行密钥那一半（用假的 navigator.credentials）。
   fetch 换成假的，按路径回话 */

type Call = { method: string; path: string; headers: Record<string, string>; body: unknown };
type Reply = { status: number; body?: unknown };

let calls: Call[];
let replies: Record<string, Reply | (() => Reply)>;
let throwFetch: boolean;

const route = (method: string, path: string, reply: Reply | (() => Reply)) => {
  replies[`${method} ${path}`] = reply;
};

beforeEach(() => {
  calls = [];
  replies = {};
  throwFetch = false;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (throwFetch) throw new TypeError('Failed to fetch');
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      path,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    const r = replies[`${method} ${path}`];
    const reply = typeof r === 'function' ? r() : r;
    if (!reply) return new Response('{}', { status: 404 });
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body ?? {}), {
      status: reply.status,
    });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  setLoginCheck(null);
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof AuthError ? e.code : `非 AuthError：${String(e)}`;
  }
  return 'ok';
};

describe('查登录状态', () => {
  it('四项都取过来；缺的当没有', async () => {
    route('GET', '/api/auth', { status: 200, body: { loggedIn: true, passwordSet: true } });
    expect(await httpAuth.status()).toEqual({
      loggedIn: true,
      passwordSet: true,
      passkeyAvailable: false,
      passkeyAdded: false,
    });
  });
  it('连不上、核心服务回了别的状态都是 unreachable', async () => {
    route('GET', '/api/auth', { status: 500 });
    expect(await code(httpAuth.status())).toBe('unreachable');
    throwFetch = true;
    expect(await code(httpAuth.status())).toBe('unreachable');
  });
});

describe('密码登录', () => {
  const login = () => httpAuth.loginPassword('pw');
  it('204 成功，请求体是 {password}，带 JSON 的 Content-Type', async () => {
    route('POST', '/api/auth/login', { status: 204 });
    expect(await code(login())).toBe('ok');
    expect(calls[0]).toMatchObject({
      body: { password: 'pw' },
      headers: { 'Content-Type': 'application/json' },
    });
  });
  it('401 密码错；409 没设密码；429 看代号：paused 是整个暂停，别的是这个来源被锁', async () => {
    route('POST', '/api/auth/login', { status: 401, body: { code: 'wrong-password' } });
    expect(await code(login())).toBe('wrong-password');
    route('POST', '/api/auth/login', { status: 409, body: { code: 'no-password' } });
    expect(await code(login())).toBe('no-password');
    route('POST', '/api/auth/login', { status: 429, body: { code: 'paused' } });
    expect(await code(login())).toBe('paused');
    route('POST', '/api/auth/login', { status: 429, body: { code: 'locked' } });
    expect(await code(login())).toBe('locked');
  });
  it('登录接口的 401 是密码错，不当成登录失效（不报警）', async () => {
    const alarm = vi.fn();
    setLoginCheck(alarm);
    route('POST', '/api/auth/login', { status: 401, body: { code: 'wrong-password' } });
    await code(login());
    expect(alarm).not.toHaveBeenCalled();
  });
  it('别的状态（403 被访问控制拒了、500）当连不上', async () => {
    route('POST', '/api/auth/login', { status: 403 });
    expect(await code(login())).toBe('unreachable');
    route('POST', '/api/auth/login', { status: 500 });
    expect(await code(login())).toBe('unreachable');
  });
});

describe('退出登录', () => {
  it('204 是退出了；401（本来就没登录）也当退出了；别的当连不上', async () => {
    route('POST', '/api/auth/logout', { status: 204 });
    expect(await code(httpAuth.logout())).toBe('ok');
    route('POST', '/api/auth/logout', { status: 401 });
    expect(await code(httpAuth.logout())).toBe('ok');
    route('POST', '/api/auth/logout', { status: 500 });
    expect(await code(httpAuth.logout())).toBe('unreachable');
  });
});

describe('改密码', () => {
  const change = () => httpAuth.changePassword('old', 'newpassword123');
  it('200 成功，送 {currentPassword, newPassword}', async () => {
    route('POST', '/api/auth/password', { status: 200, body: { message: '密码已修改' } });
    expect(await code(change())).toBe('ok');
    expect(calls[0].body).toEqual({ currentPassword: 'old', newPassword: 'newpassword123' });
  });
  it('当前密码错是 403，不报警（不是登录失效）；429 看代号', async () => {
    const alarm = vi.fn();
    setLoginCheck(alarm);
    route('POST', '/api/auth/password', { status: 403, body: { code: 'wrong-password' } });
    expect(await code(change())).toBe('wrong-password');
    route('POST', '/api/auth/password', { status: 429, body: { code: 'locked' } });
    expect(await code(change())).toBe('locked');
    route('POST', '/api/auth/password', { status: 429, body: { code: 'paused' } });
    expect(await code(change())).toBe('paused');
    expect(alarm).not.toHaveBeenCalled();
  });
  it('进行时登记着：会话层查登录状态要等它结束（那时 cookie 已经是新的）', async () => {
    let release!: () => void;
    route('POST', '/api/auth/password', { status: 200 });
    const gate = new Promise<void>((r) => (release = r));
    const slow = fetch;
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
      await gate;
      return slow(...a);
    });
    const p = change();
    let held = false;
    void heldChecks().then(() => (held = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(held).toBe(false);
    release();
    await p;
    await new Promise((r) => setTimeout(r, 10));
    expect(held).toBe(true);
  });
});

describe('通行密钥的列表、改名、删除', () => {
  it('列表：时间换成毫秒，没用过的 lastUsedAt 是 null', async () => {
    route('GET', '/api/auth/passkeys', {
      status: 200,
      body: {
        passkeys: [
          { id: 'a', name: 'Chrome · Linux', createdAt: '2026-12-18T07:42:00.000Z' },
          {
            id: 'b',
            name: 'Safari · iOS',
            createdAt: '2026-12-18T07:42:00.000Z',
            usedAt: '2026-12-20T01:10:00.000Z',
          },
        ],
      },
    });
    const list = await httpAuth.passkeys();
    expect(list[0]).toEqual({
      id: 'a',
      name: 'Chrome · Linux',
      createdAt: Date.parse('2026-12-18T07:42:00.000Z'),
      lastUsedAt: null,
    });
    expect(list[1].lastUsedAt).toBe(Date.parse('2026-12-20T01:10:00.000Z'));
  });
  it('改名：PATCH 到凭据 id 的地址（id 编码），送 {name}；不合规、不存在写核心服务的原话', async () => {
    route('PATCH', '/api/auth/passkeys/a%2Fb', {
      status: 200,
      body: { id: 'a/b', name: '书房', createdAt: '2026-12-18T07:42:00.000Z' },
    });
    expect((await httpAuth.renamePasskey('a/b', '书房')).name).toBe('书房');
    expect(calls[0].body).toEqual({ name: '书房' });
    route('PATCH', '/api/auth/passkeys/a%2Fb', {
      status: 400,
      body: { code: 'invalid-name', error: '名称须为 1 至 64 个字符' },
    });
    await expect(httpAuth.renamePasskey('a/b', 'x')).rejects.toMatchObject({
      code: 'rejected',
      reason: '名称须为 1 至 64 个字符',
    });
    route('PATCH', '/api/auth/passkeys/a%2Fb', {
      status: 404,
      body: { code: 'not-found', error: '通行密钥不存在' },
    });
    await expect(httpAuth.renamePasskey('a/b', 'x')).rejects.toMatchObject({
      reason: '通行密钥不存在',
    });
  });
  it('删除：DELETE 也带 JSON 的 Content-Type；204 成功；404 写原话', async () => {
    route('DELETE', '/api/auth/passkeys/k1', { status: 204 });
    expect(await code(httpAuth.deletePasskey('k1'))).toBe('ok');
    expect(calls[0].headers).toMatchObject({ 'Content-Type': 'application/json' });
    route('DELETE', '/api/auth/passkeys/k1', {
      status: 404,
      body: { code: 'not-found', error: '通行密钥不存在' },
    });
    await expect(httpAuth.deletePasskey('k1')).rejects.toMatchObject({ code: 'rejected' });
  });
});

/* ---------- 浏览器的通行密钥（假的 navigator.credentials） ---------- */

const REQUEST_OPTIONS = { challenge: 'c', rpId: 'localhost', allowCredentials: [] };
const CREATION_OPTIONS = { challenge: 'c', rp: { id: 'localhost', name: '洛璃' } };

function fakeBrowser(over: {
  get?: (o: unknown) => Promise<unknown>;
  create?: (o: unknown) => Promise<unknown>;
  conditional?: boolean;
}) {
  vi.stubGlobal(
    'PublicKeyCredential',
    class {
      static parseRequestOptionsFromJSON = (o: unknown) => ({ parsed: 'request', o });
      static parseCreationOptionsFromJSON = (o: unknown) => ({ parsed: 'creation', o });
      static isConditionalMediationAvailable = async () => over.conditional ?? true;
    },
  );
  const credentials = {
    get: vi.fn(over.get ?? (async () => ({ toJSON: () => ({ id: 'cred', type: 'public-key' }) }))),
    create: vi.fn(
      over.create ?? (async () => ({ toJSON: () => ({ id: 'new', type: 'public-key' }) })),
    ),
  };
  vi.stubGlobal('navigator', { credentials });
  return credentials;
}
const dom = (name: string, message = '') => new DOMException(message, name);

describe('通行密钥登录', () => {
  beforeEach(() => {
    route('POST', '/api/auth/login/passkey/options', { status: 200, body: REQUEST_OPTIONS });
  });
  it('取选项 → 浏览器 get → 把 credential.toJSON() 交给核心服务', async () => {
    const credentials = fakeBrowser({});
    route('POST', '/api/auth/login/passkey', { status: 204 });
    expect(await code(httpAuth.loginPasskey())).toBe('ok');
    expect(calls.map((c) => c.path)).toEqual([
      '/api/auth/login/passkey/options',
      '/api/auth/login/passkey',
    ]);
    expect(calls[1].body).toEqual({ id: 'cred', type: 'public-key' });
    expect(credentials.get.mock.calls[0][0]).toMatchObject({
      publicKey: { parsed: 'request', o: REQUEST_OPTIONS },
    });
    expect(credentials.get.mock.calls[0][0]).not.toHaveProperty('mediation');
  });
  it('用户取消（NotAllowedError、AbortError）是 cancelled，不去找核心服务', async () => {
    fakeBrowser({
      get: async () => {
        throw dom('NotAllowedError');
      },
    });
    expect(await code(httpAuth.loginPasskey())).toBe('cancelled');
    fakeBrowser({
      get: async () => {
        throw dom('AbortError');
      },
    });
    expect(await code(httpAuth.loginPasskey())).toBe('cancelled');
    expect(calls.filter((c) => c.path === '/api/auth/login/passkey')).toHaveLength(0);
  });
  it('浏览器别的失败、核心服务 401（核对没过）、浏览器没有这套接口都是 passkey-failed', async () => {
    fakeBrowser({
      get: async () => {
        throw dom('SecurityError');
      },
    });
    expect(await code(httpAuth.loginPasskey())).toBe('passkey-failed');
    fakeBrowser({});
    route('POST', '/api/auth/login/passkey', { status: 401, body: { code: 'passkey-failed' } });
    expect(await code(httpAuth.loginPasskey())).toBe('passkey-failed');
    vi.stubGlobal('PublicKeyCredential', undefined);
    expect(await code(httpAuth.loginPasskey())).toBe('passkey-failed');
  });
  it('登录接口的 401 不当成登录失效', async () => {
    const alarm = vi.fn();
    setLoginCheck(alarm);
    fakeBrowser({});
    route('POST', '/api/auth/login/passkey', { status: 401, body: { code: 'passkey-failed' } });
    await code(httpAuth.loginPasskey());
    expect(alarm).not.toHaveBeenCalled();
  });
  it('密码框的自动填充：带 mediation: conditional 和 signal；浏览器不支持时 autofillSupported 为 false', async () => {
    const credentials = fakeBrowser({});
    route('POST', '/api/auth/login/passkey', { status: 204 });
    const ctl = new AbortController();
    expect(await httpAuth.autofillSupported()).toBe(true);
    expect(await code(httpAuth.loginPasskeyAutofill(ctl.signal))).toBe('ok');
    expect(credentials.get.mock.calls[0][0]).toMatchObject({
      mediation: 'conditional',
      signal: ctl.signal,
    });
    fakeBrowser({ conditional: false });
    expect(await httpAuth.autofillSupported()).toBe(false);
    vi.stubGlobal('PublicKeyCredential', undefined);
    expect(await httpAuth.autofillSupported()).toBe(false);
  });
});

describe('添加通行密钥', () => {
  const add = (onOk = vi.fn()) => ({ onOk, done: httpAuth.addPasskey('pw', onOk) });
  const optionsOk = () =>
    route('POST', '/api/auth/passkeys/options', { status: 200, body: CREATION_OPTIONS });
  const created = {
    status: 201,
    body: { id: 'new', name: 'Chrome · Linux', createdAt: '2026-12-18T07:42:00.000Z' },
  };

  it('先带当前密码要选项；对了才调 onPasswordOk，再走浏览器，最后交给核心服务', async () => {
    optionsOk();
    const credentials = fakeBrowser({});
    route('POST', '/api/auth/passkeys', created);
    const { onOk, done } = add();
    expect((await done).id).toBe('new');
    expect(onOk).toHaveBeenCalledTimes(1);
    expect(calls[0].body).toEqual({ currentPassword: 'pw' });
    expect(credentials.create.mock.calls[0][0]).toMatchObject({
      publicKey: { parsed: 'creation', o: CREATION_OPTIONS },
    });
    expect(calls[1].body).toEqual({ id: 'new', type: 'public-key' });
  });
  it('当前密码错（403）、被锁（429）：不调 onPasswordOk，不碰浏览器', async () => {
    const credentials = fakeBrowser({});
    route('POST', '/api/auth/passkeys/options', { status: 403, body: { code: 'wrong-password' } });
    const wrong = add();
    expect(await code(wrong.done)).toBe('wrong-password');
    route('POST', '/api/auth/passkeys/options', { status: 429, body: { code: 'paused' } });
    expect(await code(add().done)).toBe('paused');
    expect(wrong.onOk).not.toHaveBeenCalled();
    expect(credentials.create).not.toHaveBeenCalled();
  });
  it('设备上已经有（InvalidStateError）是 exists；用户取消是 cancelled；别的失败带浏览器给的原因', async () => {
    optionsOk();
    fakeBrowser({
      create: async () => {
        throw dom('InvalidStateError');
      },
    });
    expect(await code(add().done)).toBe('exists');
    fakeBrowser({
      create: async () => {
        throw dom('NotAllowedError');
      },
    });
    expect(await code(add().done)).toBe('cancelled');
    fakeBrowser({
      create: async () => {
        throw dom('SecurityError', '此站点不能用通行密钥');
      },
    });
    await expect(add().done).rejects.toMatchObject({
      code: 'failed',
      reason: '此站点不能用通行密钥',
    });
  });
  it('浏览器那一步过了、核心服务没收（400）是 failed，没有原因', async () => {
    optionsOk();
    fakeBrowser({});
    route('POST', '/api/auth/passkeys', { status: 400, body: { code: 'passkey-failed' } });
    await expect(add().done).rejects.toMatchObject({ code: 'failed', reason: undefined });
  });
});

describe('要登录的接口回 401：登录丢了，报警一次并抛 unauthorized', () => {
  /** 密码这一步过了（浏览器也创建好了），提交这一步才回 401 */
  const addSubmit = () => {
    route('POST', '/api/auth/passkeys/options', { status: 200, body: CREATION_OPTIONS });
    fakeBrowser({});
    return httpAuth.addPasskey('pw', vi.fn());
  };
  it.each([
    ['列表', 'GET', '/api/auth/passkeys', () => httpAuth.passkeys()],
    ['改名', 'PATCH', '/api/auth/passkeys/k1', () => httpAuth.renamePasskey('k1', 'x')],
    ['删除', 'DELETE', '/api/auth/passkeys/k1', () => httpAuth.deletePasskey('k1')],
    [
      '改密码',
      'POST',
      '/api/auth/password',
      () => httpAuth.changePassword('old', 'newpassword123'),
    ],
    [
      '添加：密码这一步',
      'POST',
      '/api/auth/passkeys/options',
      () => httpAuth.addPasskey('pw', vi.fn()),
    ],
    ['添加：提交这一步', 'POST', '/api/auth/passkeys', addSubmit],
  ])('%s', async (_name, method, path, run) => {
    const alarm = vi.fn();
    setLoginCheck(alarm);
    route(method, path, { status: 401 });
    expect(await code(run())).toBe('unauthorized');
    expect(alarm).toHaveBeenCalledTimes(1);
  });
});
