import { AuthError, authApi } from './auth-api';
import type { AuthStatus } from './auth-api';
import { passkeyHint, passwordHint } from './auth-rules';
import type { LoginHint } from './auth-rules';
import { auth, showLogin } from './auth';
import type { AuthState } from './auth';
import { skipDraftGuard } from './drafts';
import { heldChecks, holdChecks, setLoginCheck } from './guard';
import { getSource } from './source';

/* 会话：打开页面时查登录、登录成功进面板、退出和登录被撤掉时回登录页。管「什么时候」，界面上的状态在 auth.ts，接口在 auth-api.ts。

   - 打开页面（initSession）：正式构建先查 GET /api/auth：没登录是登录页，不连实时事件、不取任何数据；登录着才启动数据源（连实时事件、取数据）。
     查不到（核心服务连不上）也是登录页，写「无法连接核心服务」，隔几秒再查，通了就照结果。开发模式（模拟数据源）默认是登录着的，不查。
   - 登录丢了：集中的请求、对话的传输收到 401，或者实时事件断开，都只是「可能丢了」（guard.ts 的 loginMaybeLost）：查一次 GET /api/auth，
     loggedIn 为 false 才回登录页，写「登录已失效，请重新登录」；还登录着（只是网络断了）什么都不做，实时事件照旧自己重连。
     自己改了登录的请求（改密码换 cookie、删当前用的那把通行密钥）进行时先等它们结束再查（guard.ts 的 holdChecks）。
   - 退出（自己点「退出登录」）、登录丢了：都是 leave：停掉数据源（断开实时事件）、收掉「此刻」的小窗、全屏、看图层和资料卡，换成登录页。
     正式构建里随后整页重新加载一次：面板里各处的数据（会话、消息、设置、提示词、记忆、草稿、聊天的状态……）散在几十个模块里，
     一个个清既容易漏、也没法证明清干净了；重新加载是唯一保证「下一次登录看到的只有新取的数据、不混着旧的」的做法。
     登录页上的提示靠 sessionStorage 带过去（用后即删），重新加载后的登录页不再放进场动画，免得闪一下。
     开发模式（模拟数据）不重新加载、也不停数据源：演示面板里要来回切。 */

const HANDOFF_KEY = 'luoli.login-handoff';
/** 登录页进场的动画走完再重新加载（对话框的进场时长再留一点） */
const RELOAD_AFTER_MS = 420;
/** 打开页面时查不到登录状态：隔多久再查 */
const STATUS_RETRY_MS = 3000;

/** 登录已经没了（自己退出了、查出被撤掉了）：不再查、不再报；再登录成功时恢复 */
let closed = false;
let leaving: Promise<void> | null = null;
let checking: Promise<void> | null = null;
/** 正在跑的数据源的停止函数；没跑是 null */
let stopSource: (() => void) | null = null;
let statusTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * 面板要走时界面上的收尾：收起「此刻」的小窗、看图层、资料卡，等全屏收完，再摆出登录页（hint、over 同 showLogin）。
 * 这些都在界面的状态里，会话层不直接引它们，由 boot.ts 装上；没装时直接摆出登录页
 */
let leaveView = async (hint: LoginHint | null, over: Partial<AuthState>): Promise<void> =>
  showLogin(hint, over);
export function setLeaveView(fn: typeof leaveView): void {
  leaveView = fn;
}

const isLive = () => getSource().kind === 'live';
const codeOf = (e: unknown) => (e instanceof AuthError ? e.code : 'unreachable');

function startSource() {
  stopSource ??= getSource().start();
}

/** 回登录页要带过去的提示（整页重新加载后用） */
interface Handoff {
  hint: LoginHint | null;
}

function takeHandoff(): Handoff | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (raw === null) return null;
    sessionStorage.removeItem(HANDOFF_KEY);
    const h = (JSON.parse(raw) as Partial<Handoff>).hint;
    return { hint: typeof h === 'string' ? h : null };
  } catch {
    return null;
  }
}

/** 进面板：启动数据源（登录页留着淡出，见 app.tsx） */
export function enterPanel() {
  closed = false;
  auth.set({ phase: 'panel', hint: null, busy: null, paused: false, unset: false, intro: true });
  startSource();
}

/** 登录页上跟着登录状态变的几样：还没设密码、出不出通行密钥的钮 */
const viewOf = (st: AuthStatus) => ({
  unset: !st.passwordSet,
  passkey: st.passkeyAvailable && st.passkeyAdded,
});

/** 按查到的登录状态摆好界面 */
function applyStatus(st: AuthStatus, handoff: Handoff | null) {
  if (st.loggedIn) {
    enterPanel();
    return;
  }
  closed = true;
  showLogin(handoff?.hint ?? null, { ...viewOf(st), intro: handoff === null });
}

/** 打开页面时调一次（boot 之后、渲染之前） */
export async function initSession(): Promise<void> {
  if (!isLive()) {
    // 开发模式：模拟的数据源，默认登录着；演示面板里再切到登录页
    enterPanel();
    return;
  }
  setLoginCheck(lost);
  const handoff = takeHandoff();
  const load = async (): Promise<void> => {
    try {
      applyStatus(await authApi().status(), handoff);
    } catch {
      // 核心服务连不上：登录页写「无法连接核心服务」，隔几秒再查，通了就照结果
      closed = true;
      showLogin('down', { intro: handoff === null });
      statusTimer = setTimeout(() => void load(), STATUS_RETRY_MS);
    }
  };
  await load();
}

/* ---------- 登录丢了 ---------- */

async function check(): Promise<void> {
  if (closed) return;
  await heldChecks();
  if (closed) return;
  let st: AuthStatus;
  try {
    st = await authApi().status();
  } catch {
    return;
  }
  if (closed || st.loggedIn) return;
  void leave('expired');
}

/** 登录可能丢了：查一次，同一时刻只查一次 */
function lost(): void {
  checking ??= check().finally(() => {
    checking = null;
  });
}

/**
 * 回登录页。hint 是登录页上的提示（登录被撤掉是 expired，自己退出没有）。
 * 正式构建里最后整页重新加载一次（见上面的说明），所以返回时页面快没了；开发模式只是换界面
 */
export function leave(hint: LoginHint | null): Promise<void> {
  closed = true;
  leaving ??= (async () => {
    clearTimeout(statusTimer);
    const live = isLive();
    if (live) {
      // 先断开实时事件：不再有数据进来
      stopSource?.();
      stopSource = null;
    }
    stopAutofill();
    // 登录页要不要出通行密钥的钮、是不是还没设密码，问核心服务（和收全屏同时进行）；问不到就用默认的，整页重新加载后会按查到的重摆
    const over = authApi()
      .status()
      .then(viewOf, () => ({}));
    await leaveView(hint, await over);
    if (!live) return;
    try {
      sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ hint } satisfies Handoff));
    } catch {
      /* 存不了就没有提示，照样回登录页 */
    }
    await new Promise((r) => setTimeout(r, RELOAD_AFTER_MS));
    skipDraftGuard();
    location.reload();
  })().finally(() => {
    leaving = null;
  });
  return leaving;
}

/** 点了「退出登录」：退出成功后回登录页，不写「登录已失效」；没退成时抛错（界面写原因） */
export async function logout(): Promise<void> {
  await holdChecks(
    authApi()
      .logout()
      // 退出成功的那一刻起，登录就是没了：实时事件被断开、别的请求 401 都不再当成「登录失效」
      .then(() => {
        closed = true;
      }),
  );
  await leave(null);
}

/* ---------- 登录页上的登录 ---------- */

/** 用密码登录。ok：进面板；wrong：密码错（登录页清空密码框、焦点回到框里）；fail：别的没成（提示已经写在页上） */
export async function loginWithPassword(password: string): Promise<'ok' | 'wrong' | 'fail'> {
  if (auth.get().busy) return 'fail';
  auth.set({ busy: 'password', hint: null });
  try {
    await authApi().loginPassword(password);
  } catch (e) {
    const code = codeOf(e);
    auth.set({
      busy: null,
      hint: passwordHint(code),
      ...(code === 'paused' ? { paused: true } : {}),
      ...(code === 'no-password' ? { unset: true } : {}),
    });
    return code === 'wrong-password' ? 'wrong' : 'fail';
  }
  stopAutofill();
  enterPanel();
  return 'ok';
}

/** 点了「使用通行密钥登录」：先停掉自动填充里那一个（浏览器同时只有一个通行密钥请求）；用户自己取消弹窗时什么都不提示 */
export async function loginWithPasskey(): Promise<'ok' | 'fail'> {
  if (auth.get().busy) return 'fail';
  stopAutofill();
  auth.set({ busy: 'passkey', hint: null });
  try {
    await authApi().loginPasskey();
  } catch (e) {
    auth.set({ busy: null, hint: passkeyHint(codeOf(e)) });
    void startAutofill();
    return 'fail';
  }
  enterPanel();
  return 'ok';
}

/* ---------- 密码框的自动填充里列出通行密钥 ---------- */

let autofill: AbortController | null = null;
/** 一轮不满这么久就结束的不再重起（浏览器立刻拒绝时不空转） */
const AUTOFILL_MIN_MS = 5000;

/**
 * 登录页打开时起：用户在密码框的自动填充里点了通行密钥就登录。浏览器不支持（autofillSupported 为 false）时什么都不做；
 * 一轮超时（浏览器的 timeout，核心服务给的）后接着起下一轮；验证没过写提示、接着等
 */
export async function startAutofill(): Promise<void> {
  stopAutofill();
  let supported = false;
  try {
    supported = await authApi().autofillSupported();
  } catch {
    /* 当不支持 */
  }
  if (!supported) return;
  const ctl = new AbortController();
  autofill = ctl;
  while (!ctl.signal.aborted) {
    const began = Date.now();
    try {
      await authApi().loginPasskeyAutofill(ctl.signal);
      if (ctl.signal.aborted) return;
      autofill = null;
      enterPanel();
      return;
    } catch (e) {
      if (ctl.signal.aborted) return;
      const code = codeOf(e);
      if (code === 'unreachable') {
        auth.set({ hint: 'down' });
        return;
      }
      if (code === 'passkey-failed') auth.set({ hint: 'passkey' });
      if (Date.now() - began < AUTOFILL_MIN_MS) return;
    }
  }
}

/** 点了钮、离开登录页时中止 */
export function stopAutofill(): void {
  autofill?.abort();
  autofill = null;
}
