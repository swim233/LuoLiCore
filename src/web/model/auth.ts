import { createStore, useStore } from '@luoli/ui/store';
import type { LoginHint } from './auth-rules';

/* 登录的状态：现在显示的是面板还是登录页，登录页上的提示、正在做什么。只管界面上的状态；
   谁来改它（打开页面时查登录、登录、退出、登录被撤掉、回登录页时清掉数据）在 session.ts。
   开发模式的演示面板能直接摆成各种状态（setLoginView）。 */

export interface AuthState {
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
  /** 出「使用通行密钥登录」：这个地址能用通行密钥，而且至少添加过一把；还没取到登录状态时不出 */
  passkey: boolean;
  /** 登录页进场放动画（整页重新加载后接着上一页的登录页时不放，免得闪一下） */
  intro: boolean;
}

const LOGIN: AuthState = {
  phase: 'login',
  hint: null,
  busy: null,
  paused: false,
  unset: false,
  passkey: false,
  intro: true,
};

export const auth = createStore<AuthState>({ ...LOGIN, phase: 'panel' });
export const useAuth = <R>(sel: (s: AuthState) => R) => useStore(auth, sel);

/** 换成登录页：hint 是页上的提示（登录被撤掉时是 expired）；暂停、还没设密码都重新来过 */
export function showLogin(hint: LoginHint | null = null, over: Partial<AuthState> = {}) {
  auth.set({ ...LOGIN, hint, ...over });
}

/** 换成面板 */
export function showPanel() {
  auth.set({ ...LOGIN, phase: 'panel' });
}

/** 登录页上直接摆成某个状态（演示用）：提示、请求中、暂停、还没设密码 */
export function setLoginView(view: Partial<Pick<AuthState, 'hint' | 'busy' | 'paused' | 'unset'>>) {
  auth.set({ hint: null, busy: null, paused: false, unset: false, ...view });
}
