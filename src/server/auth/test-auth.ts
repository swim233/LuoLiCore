import { expect } from 'vitest';

// 登录接口的几个测试共用的东西：测试里设的密码和调小的 scrypt 参数、请求头、假时钟、从响应里取 cookie、
// 对端的地址、读实时事件的流

/** 测试里设的密码 */
export const password = 'correct horse battery staple';

/** 调小的 scrypt 参数：测试里设的密码照这个存（存的那一串带参数，验的时候照它算） */
export const cheap = { N: 1024, r: 8, p: 1 };

export const json = { 'content-type': 'application/json' };

/** 安卓上的 Chrome（登录通知、通行密钥的默认名字认得出「Chrome · Android」） */
export const chromeAndroid =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

/** 假时钟：登录的「现在」，只在 advance 时走 */
export function fakeClock(start = '2026-12-18T08:00:00.000Z') {
  const clock = { now: Date.parse(start) };
  return {
    now: () => new Date(clock.now),
    advance: (ms: number) => {
      clock.now += ms;
    },
  };
}

/** 响应里的 Set-Cookie（只看第一个）：名字、值、属性 */
export function setCookieOf(response: Response) {
  const [line] = response.headers.getSetCookie();
  if (!line) return undefined;
  const [pair = '', ...attributes] = line.split(/;\s*/);
  const eq = pair.indexOf('=');
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), attributes };
}

/** 响应里的登录 cookie（只看第一个 Set-Cookie），写成 Cookie 头 */
export function cookieOf(response: Response): string | undefined {
  return response.headers.getSetCookie()[0]?.split(';')[0];
}

/** 交给 service.bare 的第三个参数：TCP 对端是 peer 这个地址；没给时 undefined（照默认的对端） */
export const fromPeer = (peer: string | undefined) =>
  peer ? { incoming: { socket: { remoteAddress: peer } } } : undefined;

/**
 * 读实时事件的流（GET /api/events 的响应，要是 200），先读到 hello（没读到就结束了算错）。读的那一端放进 cleanups，
 * 用例结束时取消。返回：
 * - ended(timeoutMs)：等到流结束；等到超时还没结束就是 false；
 * - receives(marker)：之后推的事件里收得到 marker
 */
export async function readEvents(response: Response, cleanups: Array<() => unknown>) {
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel().catch(() => {}));
  const decoder = new TextDecoder();
  let text = '';
  let ended = false;
  // 超时时还没读到的那一次读留着，下次接着等它（不然它读到的数据就丢了）
  let pending: ReturnType<typeof reader.read> | undefined;
  /** 读到满足条件或者流结束为止；返回流结束了没有 */
  const readUntil = async (done: (text: string) => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    while (!ended && !done(text)) {
      let timer: NodeJS.Timeout | undefined;
      pending ??= reader.read();
      const result = await Promise.race([
        pending,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()));
        }),
      ]);
      clearTimeout(timer);
      if (!result) throw new Error(`等待 SSE 超时，已收到：${text}`);
      pending = undefined;
      if (result.done) ended = true;
      else text += decoder.decode(result.value, { stream: true });
    }
    return ended;
  };
  if (await readUntil((t) => t.includes('event: hello'))) {
    throw new Error('SSE 没等到 hello 就结束了');
  }
  return {
    ended: async (timeoutMs = 2000) => {
      try {
        return await readUntil(() => false, timeoutMs);
      } catch {
        return false;
      }
    },
    receives: async (marker: string) => {
      await readUntil((t) => t.includes(marker));
      return text.includes(marker);
    },
  };
}
