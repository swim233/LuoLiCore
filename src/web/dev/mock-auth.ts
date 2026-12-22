import { auth } from '../model/auth';
import { AuthError } from '../model/auth-api';
import type { AuthApi, Passkey } from '../model/auth-api';
import { delay } from './delay';

/* 模拟的登录与账号接口（开发模式用）：形状是 model/auth-api.ts 的 AuthApi，正式页面用的是 model/auth-http.ts 接核心服务的真接口。
   点「登录」（任意密码）、点「使用通行密钥登录」、改密码、添加通行密钥都成功；通行密钥的列表是内存里的一份，一开始有三把。
   浏览器那一步（navigator.credentials）不真走：只是等一会儿。 */

const HOUR = 3600e3;
const DAY = 24 * HOUR;

/** 演示的通行密钥：添加和最近使用的时刻照现在往前推，这样三种写法（今天的钟点、昨天加钟点、月日加钟点）都见得到 */
function seed(): Passkey[] {
  const now = Date.now();
  return [
    { id: 'pk-1', name: 'Chrome · Android', createdAt: now - 3 * DAY, lastUsedAt: now - 2 * HOUR },
    {
      id: 'pk-2',
      name: 'Safari · iOS',
      createdAt: now - 12 * DAY,
      lastUsedAt: now - DAY - 2 * HOUR,
    },
    { id: 'pk-3', name: 'Chrome · Linux', createdAt: now - 20 * 60e3, lastUsedAt: null },
  ];
}

let keys = seed();
let n = 3;

/** 新添加的这一把的默认名字：浏览器加系统（服务端从 User-Agent 里取，演示里取这个浏览器的） */
function defaultName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : '浏览器';
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '未知系统';
  return `${browser} · ${os}`;
}

export const mockAuth: AuthApi = {
  async status() {
    await delay(150);
    return {
      loggedIn: auth.get().phase === 'panel',
      passwordSet: true,
      passkeyAvailable: true,
      passkeyAdded: keys.length > 0,
    };
  },
  async autofillSupported() {
    return false;
  },
  async loginPasskeyAutofill(signal) {
    // 演示里不真走浏览器的自动填充：等到被中止
    await new Promise<void>((_res, rej) =>
      signal.addEventListener('abort', () => rej(new AuthError('cancelled')), { once: true }),
    );
  },
  async loginPassword() {
    await delay(700);
  },
  async loginPasskey() {
    await delay(900);
  },
  async logout() {
    await delay(300);
  },
  async changePassword() {
    await delay(800);
  },
  async passkeys() {
    await delay(200);
    return keys.map((k) => ({ ...k }));
  },
  async addPasskey(_password, onPasswordOk) {
    await delay(600);
    onPasswordOk();
    // 浏览器的通行密钥弹窗
    await delay(1000);
    const pk: Passkey = {
      id: `pk-${++n}`,
      name: defaultName(),
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    keys.push(pk);
    return { ...pk };
  },
  async renamePasskey(id, name) {
    await delay(500);
    const k = keys.find((x) => x.id === id);
    if (!k) throw new AuthError('failed');
    k.name = name;
    return { ...k };
  },
  async deletePasskey(id) {
    await delay(400);
    keys = keys.filter((x) => x.id !== id);
  },
};
