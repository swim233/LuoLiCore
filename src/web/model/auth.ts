import { createStore, useStore } from '@luoli/ui/store';
import { AuthError, authApi } from './auth-api';
import { passkeyHint, passwordHint } from './auth-rules';
import type { LoginHint } from './auth-rules';

/* 登录的状态：现在显示的是面板还是登录页，登录页上的提示、正在做什么。
   正式构建里默认是面板（还没接真的登录，接口还是 401）；开发模式的演示面板能切到登录页。
   面板要走时（退出登录、登录被撤掉）经 state/leave.ts 的 leavePanel：先把全屏收了再换成登录页。 */

interface AuthState {
  /** 面板、登录页 */
  phase: 'panel' | 'login';
  /** 登录页上的提示；没有提示是 null */
  hint: LoginHint | null;
  /** 正在请求：密码登录、通行密钥登录 */
  busy: 'password' | 'passkey' | null;
  /** 密码登录整个暂停（各来源合计输错太多次）：密码那一半变淡、不能用，通行密钥照常 */
  paused: boolean;
  /** 还没设过密码：整块只剩标题和一句话 */
  unset: boolean;
}

const LOGIN: AuthState = { phase: 'login', hint: null, busy: null, paused: false, unset: false };

export const auth = createStore<AuthState>({ ...LOGIN, phase: 'panel' });
export const useAuth = <R>(sel: (s: AuthState) => R) => useStore(auth, sel);

/** 换成登录页：hint 是页上的提示（登录被撤掉时是 expired）；暂停、还没设密码都重新来过（真的接口是登录页打开时才查） */
export function showLogin(hint: LoginHint | null = null) {
  auth.set({ ...LOGIN, hint });
}

/** 换成面板 */
export function showPanel() {
  auth.set({ ...LOGIN, phase: 'panel' });
}

/** 登录页上直接摆成某个状态（演示用）：提示、请求中、暂停、还没设密码 */
export function setLoginView(view: Partial<Pick<AuthState, 'hint' | 'busy' | 'paused' | 'unset'>>) {
  auth.set({ hint: null, busy: null, paused: false, unset: false, ...view });
}

const codeOf = (e: unknown) => (e instanceof AuthError ? e.code : 'unreachable');

/** 用密码登录。ok：进面板；wrong：密码错（登录页清空密码框、焦点回到框里）；fail：别的没成（提示已经写在页上） */
export async function loginWithPassword(password: string): Promise<'ok' | 'wrong' | 'fail'> {
  if (auth.get().busy) return 'fail';
  auth.set({ busy: 'password', hint: null });
  try {
    await authApi().loginPassword(password);
  } catch (e) {
    const code = codeOf(e);
    const hint = passwordHint(code);
    auth.set({
      busy: null,
      hint,
      ...(code === 'paused' ? { paused: true } : {}),
      ...(code === 'unset' ? { unset: true } : {}),
    });
    return code === 'wrong-password' ? 'wrong' : 'fail';
  }
  showPanel();
  return 'ok';
}

/** 用通行密钥登录；用户自己取消了浏览器的弹窗时什么都不提示 */
export async function loginWithPasskey(): Promise<'ok' | 'fail'> {
  if (auth.get().busy) return 'fail';
  auth.set({ busy: 'passkey', hint: null });
  try {
    await authApi().loginPasskey();
  } catch (e) {
    auth.set({ busy: null, hint: passkeyHint(codeOf(e)) });
    return 'fail';
  }
  showPanel();
  return 'ok';
}
