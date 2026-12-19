import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi, AuthStatus } from './auth-api';
import type { DataSource } from './source';

/* 会话：打开页面时查登录、登录丢了怎么判断、退出和登录被撤掉后回登录页（正式构建里整页重新加载）、登录页上的登录和自动填充。
   登录接口、数据源、收全屏都换成假的；每条用例重新载入 session.ts（它里面有「登录是不是已经没了」这类模块级的状态） */

/* 收全屏等界面上的事换成直接摆出登录页；每次现取 auth（每条用例重新载入了模块，工厂只跑一次） */
vi.mock('../state/leave', () => ({
  leavePanel: vi.fn(async (hint, over) => {
    const { showLogin } = await import('./auth');
    showLogin(hint, over);
  }),
}));

const LOGGED_OUT: AuthStatus = {
  loggedIn: false,
  passwordSet: true,
  passkeyAvailable: true,
  passkeyAdded: true,
};
const LOGGED_IN: AuthStatus = { ...LOGGED_OUT, loggedIn: true };

type Mod = typeof import('./session');
interface Env {
  session: Mod;
  AuthError: typeof import('./auth-api').AuthError;
  holdChecks: typeof import('./guard').holdChecks;
  loginMaybeLost: () => void;
  auth: typeof import('./auth').auth;
  api: { [K in keyof AuthApi]: ReturnType<typeof vi.fn> };
  stopSource: ReturnType<typeof vi.fn>;
  startSource: ReturnType<typeof vi.fn>;
  leavePanel: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
  store: Map<string, string>;
}

async function setup(
  kind: 'live' | 'mock' = 'live',
  store = new Map<string, string>(),
): Promise<Env> {
  vi.resetModules();
  const stopSource = vi.fn();
  const startSource = vi.fn(() => stopSource);
  const reload = vi.fn();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal('location', { reload });
  const api = {
    status: vi.fn(async () => LOGGED_OUT),
    loginPassword: vi.fn(async () => {}),
    loginPasskey: vi.fn(async () => {}),
    autofillSupported: vi.fn(async () => false),
    loginPasskeyAutofill: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    changePassword: vi.fn(async () => {}),
    passkeys: vi.fn(async () => []),
    addPasskey: vi.fn(),
    renamePasskey: vi.fn(),
    deletePasskey: vi.fn(),
  };
  const guard = await import('./guard');
  const { setAuthApi, AuthError } = await import('./auth-api');
  setAuthApi(api as unknown as AuthApi);
  const { setSource } = await import('./source');
  setSource({ kind, start: startSource } as unknown as DataSource);
  const session = await import('./session');
  const { auth } = await import('./auth');
  const leave = await import('../state/leave');
  (leave.leavePanel as unknown as ReturnType<typeof vi.fn>).mockClear();
  return {
    session,
    AuthError,
    holdChecks: guard.holdChecks,
    loginMaybeLost: guard.loginMaybeLost,
    auth,
    api,
    stopSource,
    startSource,
    leavePanel: leave.leavePanel as unknown as ReturnType<typeof vi.fn>,
    reload,
    store,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** 让登录状态的查询、回登录页的几步异步都走完（不含重新加载前的等待） */
const settle = () => vi.advanceTimersByTimeAsync(50);
const RELOAD_WAIT = 500;

describe('打开页面', () => {
  it('没登录：登录页，不启动数据源（不连实时事件、不取数据）；还没设密码、能不能用通行密钥照查到的摆', async () => {
    const e = await setup();
    e.api.status.mockResolvedValue({ ...LOGGED_OUT, passwordSet: false, passkeyAdded: false });
    await e.session.initSession();
    expect(e.auth.get()).toMatchObject({
      phase: 'login',
      unset: true,
      passkey: false,
      intro: true,
    });
    expect(e.startSource).not.toHaveBeenCalled();
  });
  it('登录着：进面板，启动数据源一次', async () => {
    const e = await setup();
    e.api.status.mockResolvedValue(LOGGED_IN);
    await e.session.initSession();
    expect(e.auth.get().phase).toBe('panel');
    expect(e.startSource).toHaveBeenCalledTimes(1);
  });
  it('通行密钥的钮：这个地址能用、而且添加过才出', async () => {
    const e = await setup();
    e.api.status.mockResolvedValue({ ...LOGGED_OUT, passkeyAvailable: false });
    await e.session.initSession();
    expect(e.auth.get().passkey).toBe(false);
    const f = await setup();
    f.api.status.mockResolvedValue(LOGGED_OUT);
    await f.session.initSession();
    expect(f.auth.get().passkey).toBe(true);
  });
  it('查不到：登录页写「无法连接核心服务」，隔几秒再查，通了照结果', async () => {
    const e = await setup();
    e.api.status.mockRejectedValueOnce(new e.AuthError('unreachable'));
    await e.session.initSession();
    expect(e.auth.get()).toMatchObject({ phase: 'login', hint: 'down' });
    e.api.status.mockResolvedValue(LOGGED_IN);
    await vi.advanceTimersByTimeAsync(3100);
    expect(e.auth.get()).toMatchObject({ phase: 'panel', hint: null });
    expect(e.startSource).toHaveBeenCalledTimes(1);
  });
  it('查不到时不出通行密钥的钮，通了以后按原规矩出', async () => {
    const e = await setup();
    e.api.status.mockRejectedValueOnce(new e.AuthError('unreachable'));
    await e.session.initSession();
    expect(e.auth.get()).toMatchObject({ hint: 'down', passkey: false });
    e.api.status.mockResolvedValue(LOGGED_OUT);
    await vi.advanceTimersByTimeAsync(3100);
    expect(e.auth.get()).toMatchObject({ phase: 'login', hint: null, passkey: true });
  });
  it('整页重新加载后接着上一页：带过来的提示写在登录页上，不放进场动画，提示用后即删', async () => {
    const store = new Map([['luoli.login-handoff', JSON.stringify({ hint: 'expired' })]]);
    const e = await setup('live', store);
    await e.session.initSession();
    expect(e.auth.get()).toMatchObject({ phase: 'login', hint: 'expired', intro: false });
    expect(store.size).toBe(0);
  });
  it('开发模式（模拟数据源）：默认登录着，不查，启动数据源', async () => {
    const e = await setup('mock');
    await e.session.initSession();
    expect(e.api.status).not.toHaveBeenCalled();
    expect(e.auth.get().phase).toBe('panel');
    expect(e.startSource).toHaveBeenCalledTimes(1);
  });
});

describe('登录丢了', () => {
  async function loggedIn() {
    const e = await setup();
    e.api.status.mockResolvedValue(LOGGED_IN);
    await e.session.initSession();
    return e;
  }
  it('查出没登录了：停掉数据源、回登录页写「登录已失效」，整页重新加载，提示带过去', async () => {
    const e = await loggedIn();
    e.api.status.mockResolvedValue(LOGGED_OUT);
    e.loginMaybeLost();
    await settle();
    expect(e.stopSource).toHaveBeenCalledTimes(1);
    expect(e.leavePanel).toHaveBeenCalledWith('expired', expect.anything());
    expect(e.auth.get()).toMatchObject({ phase: 'login', hint: 'expired' });
    expect(e.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RELOAD_WAIT);
    expect(e.reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(e.store.get('luoli.login-handoff')!)).toEqual({ hint: 'expired' });
  });
  it('还登录着（只是网络断了、实时事件重连）：什么都不做', async () => {
    const e = await loggedIn();
    e.loginMaybeLost();
    await settle();
    expect(e.stopSource).not.toHaveBeenCalled();
    expect(e.auth.get().phase).toBe('panel');
    await vi.advanceTimersByTimeAsync(RELOAD_WAIT);
    expect(e.reload).not.toHaveBeenCalled();
  });
  it('查登录状态本身连不上：什么都不做（不能因为断网就把人踢回登录页）', async () => {
    const e = await loggedIn();
    e.api.status.mockRejectedValue(new e.AuthError('unreachable'));
    e.loginMaybeLost();
    await settle();
    expect(e.auth.get().phase).toBe('panel');
    expect(e.stopSource).not.toHaveBeenCalled();
  });
  it('同一时刻来很多次报警（一批请求同时 401）只查一次', async () => {
    const e = await loggedIn();
    e.api.status.mockClear();
    e.api.status.mockResolvedValue(LOGGED_OUT);
    for (let i = 0; i < 6; i++) e.loginMaybeLost();
    await settle();
    await vi.advanceTimersByTimeAsync(RELOAD_WAIT);
    // 一次查登录状态，加回登录页时问一次登录页要摆什么（要不要出通行密钥的钮）
    expect(e.api.status).toHaveBeenCalledTimes(2);
    expect(e.leavePanel).toHaveBeenCalledTimes(1);
    expect(e.reload).toHaveBeenCalledTimes(1);
  });
  it('自己改密码进行时：先等它结束再查；cookie 换成新的了，还登录着，不回登录页', async () => {
    const e = await loggedIn();
    let done!: () => void;
    const changing = e.holdChecks(new Promise<void>((r) => (done = r)));
    e.api.status.mockClear();
    e.api.status.mockResolvedValue(LOGGED_IN);
    e.loginMaybeLost();
    await settle();
    expect(e.api.status).not.toHaveBeenCalled();
    done();
    await changing;
    await settle();
    expect(e.api.status).toHaveBeenCalledTimes(1);
    expect(e.auth.get().phase).toBe('panel');
  });
  it('删掉当前用的那把通行密钥：等删完再查，没登录了才回登录页', async () => {
    const e = await loggedIn();
    let done!: () => void;
    const deleting = e.holdChecks(new Promise<void>((r) => (done = r)));
    e.api.status.mockResolvedValue(LOGGED_OUT);
    e.loginMaybeLost();
    await settle();
    expect(e.auth.get().phase).toBe('panel');
    done();
    await deleting;
    await settle();
    expect(e.auth.get()).toMatchObject({ phase: 'login', hint: 'expired' });
  });
});

describe('退出登录', () => {
  it('退出后回登录页，不写「登录已失效」；实时事件断开引来的报警不再查', async () => {
    const e = await setup();
    e.api.status.mockResolvedValue(LOGGED_IN);
    await e.session.initSession();
    e.api.status.mockClear();
    let finish!: () => void;
    e.api.logout.mockReturnValue(new Promise<void>((r) => (finish = r)));
    const out = e.session.logout();
    // 核心服务回应之前实时事件先断了
    e.loginMaybeLost();
    await settle();
    finish();
    await settle();
    e.loginMaybeLost();
    await settle();
    // 唯一的一次是回登录页时问登录页要摆什么，没有一次是「查登录有没有丢」
    expect(e.api.status).toHaveBeenCalledTimes(1);
    expect(e.leavePanel).toHaveBeenCalledWith(null, expect.anything());
    expect(e.auth.get()).toMatchObject({ phase: 'login', hint: null });
    expect(e.stopSource).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(RELOAD_WAIT);
    await out;
    expect(e.reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(e.store.get('luoli.login-handoff')!)).toEqual({ hint: null });
  });
  it('没退成（连不上）：抛错，不回登录页，数据源照旧', async () => {
    const e = await setup();
    e.api.status.mockResolvedValue(LOGGED_IN);
    await e.session.initSession();
    e.api.logout.mockRejectedValue(new e.AuthError('unreachable'));
    await expect(e.session.logout()).rejects.toMatchObject({ code: 'unreachable' });
    expect(e.auth.get().phase).toBe('panel');
    expect(e.stopSource).not.toHaveBeenCalled();
    // 失败以后登录还在：实时事件断了引来的报警照常查，还登录着就什么都不做
    e.loginMaybeLost();
    await settle();
    expect(e.auth.get().phase).toBe('panel');
  });
  it('开发模式：只换界面，不停数据源、不重新加载（演示面板里要来回切）', async () => {
    const e = await setup('mock');
    await e.session.initSession();
    await e.session.leave(null);
    expect(e.auth.get().phase).toBe('login');
    expect(e.stopSource).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RELOAD_WAIT);
    expect(e.reload).not.toHaveBeenCalled();
    e.session.enterPanel();
    expect(e.auth.get().phase).toBe('panel');
    expect(e.startSource).toHaveBeenCalledTimes(1);
  });
});

describe('登录页上登录', () => {
  async function onLoginPage() {
    const e = await setup();
    await e.session.initSession();
    return e;
  }
  it('密码对：进面板，启动数据源', async () => {
    const e = await onLoginPage();
    expect(await e.session.loginWithPassword('pw')).toBe('ok');
    expect(e.auth.get()).toMatchObject({ phase: 'panel', busy: null });
    expect(e.startSource).toHaveBeenCalledTimes(1);
  });
  it('密码错、被锁、整个暂停、没设密码：写各自的提示，不进面板；暂停时密码那一半停用', async () => {
    const e = await onLoginPage();
    const fail = async (code: ConstructorParameters<Env['AuthError']>[0]) => {
      e.api.loginPassword.mockRejectedValueOnce(new e.AuthError(code));
      return e.session.loginWithPassword('pw');
    };
    expect(await fail('wrong-password')).toBe('wrong');
    expect(e.auth.get()).toMatchObject({ hint: 'wrong', busy: null, phase: 'login' });
    expect(await fail('locked')).toBe('fail');
    expect(e.auth.get().hint).toBe('locked');
    expect(await fail('paused')).toBe('fail');
    expect(e.auth.get()).toMatchObject({ hint: 'paused', paused: true });
    expect(await fail('no-password')).toBe('fail');
    expect(e.auth.get()).toMatchObject({ hint: 'unset', unset: true });
    expect(await fail('unreachable')).toBe('fail');
    expect(e.auth.get().hint).toBe('down');
    expect(e.startSource).not.toHaveBeenCalled();
  });
  it('请求中不能重复点', async () => {
    const e = await onLoginPage();
    let finish!: () => void;
    e.api.loginPassword.mockReturnValue(new Promise<void>((r) => (finish = r)));
    const first = e.session.loginWithPassword('pw');
    expect(await e.session.loginWithPassword('pw')).toBe('fail');
    expect(e.api.loginPassword).toHaveBeenCalledTimes(1);
    finish();
    await first;
  });
  it('通行密钥：成功进面板；用户自己取消不提示；验证没过写提示；连不上写连不上', async () => {
    const e = await onLoginPage();
    e.api.loginPasskey.mockRejectedValueOnce(new e.AuthError('cancelled'));
    expect(await e.session.loginWithPasskey()).toBe('fail');
    expect(e.auth.get()).toMatchObject({ hint: null, busy: null });
    e.api.loginPasskey.mockRejectedValueOnce(new e.AuthError('passkey-failed'));
    await e.session.loginWithPasskey();
    expect(e.auth.get().hint).toBe('passkey');
    e.api.loginPasskey.mockRejectedValueOnce(new e.AuthError('unreachable'));
    await e.session.loginWithPasskey();
    expect(e.auth.get().hint).toBe('down');
    expect(await e.session.loginWithPasskey()).toBe('ok');
    expect(e.auth.get().phase).toBe('panel');
    expect(e.startSource).toHaveBeenCalledTimes(1);
  });
});

describe('密码框的自动填充里的通行密钥', () => {
  it('浏览器不支持：不起', async () => {
    const e = await setup();
    await e.session.startAutofill();
    expect(e.api.loginPasskeyAutofill).not.toHaveBeenCalled();
  });
  it('用户在自动填充里点了通行密钥：登录成功，进面板', async () => {
    const e = await setup();
    e.api.autofillSupported.mockResolvedValue(true);
    await e.session.initSession();
    await e.session.startAutofill();
    expect(e.api.loginPasskeyAutofill).toHaveBeenCalledTimes(1);
    expect(e.auth.get().phase).toBe('panel');
    expect(e.startSource).toHaveBeenCalledTimes(1);
  });
  it('点了「使用通行密钥登录」或离开登录页：中止它，被中止的不当成失败', async () => {
    const e = await setup();
    e.api.autofillSupported.mockResolvedValue(true);
    let signal!: AbortSignal;
    e.api.loginPasskeyAutofill.mockImplementation(
      (s: AbortSignal) =>
        new Promise<void>((_res, rej) => {
          signal = s;
          s.addEventListener('abort', () => rej(new e.AuthError('cancelled')));
        }),
    );
    await e.session.initSession();
    const running = e.session.startAutofill();
    await settle();
    expect(signal.aborted).toBe(false);
    e.session.stopAutofill();
    await running;
    expect(signal.aborted).toBe(true);
    expect(e.auth.get()).toMatchObject({ phase: 'login', hint: null });
  });
  it('验证没过写提示，不满 5 秒就结束的不再重起（浏览器立刻拒绝时不空转）', async () => {
    const e = await setup();
    e.api.autofillSupported.mockResolvedValue(true);
    e.api.loginPasskeyAutofill.mockRejectedValue(new e.AuthError('passkey-failed'));
    await e.session.initSession();
    await e.session.startAutofill();
    expect(e.auth.get().hint).toBe('passkey');
    expect(e.api.loginPasskeyAutofill).toHaveBeenCalledTimes(1);
  });
});
