import { setTimeout as delay } from 'node:timers/promises';
import { defaultUserAgents, FetchError, type Requester } from '@luoli/plugin-api';
import { toAmap, type Point } from './coords.js';
import { createPace } from './pace.js';

// 请求高德的接口（都是 GET），照返回里的 status、infocode 判断成败：查不成时 HTTP 状态码多半仍是 200。
// key 只能放在地址的参数里，所以这里抛出的错不带地址，也不带底下那个错（cause）

const defaultOrigin = 'https://restapi.amap.com';
/** 一次请求最多等多久 */
const defaultRequestMs = 10_000;
/** 同一个接口每秒最多请求几次：每秒 3 次就会被拒 */
const perSecond = 2;
/** 上面的一秒：高德照它收到的时间数，路上快慢不一，留一点余地 */
const defaultPaceMs = 1100;
/** 高德给的出错原因最多多少个字：它会写进历史，以后每次请求都带着 */
const maxReasonChars = 200;
/** 排了队仍被说太频繁时（同一个账号别处也在用），等多久再试一次 */
const defaultRetryMs = 1000;

/** 查不成的原因。infocode 见高德的错误码说明；别的原因都是 other */
export type AmapFailure =
  | 'network' // 连不上、超时、回的不是约定的样子
  | 'timeout'
  | 'bad-key'
  | 'wrong-key-type'
  | 'spent' // 账号的额度用完了
  | 'busy' // 太频繁，等过一次仍然不行
  | 'abroad'
  | 'too-far'
  | 'no-route'
  | 'other';

const failures: Readonly<Record<string, AmapFailure>> = {
  10001: 'bad-key',
  10013: 'bad-key',
  10009: 'wrong-key-type',
  10003: 'spent',
  10044: 'spent',
  40000: 'spent',
  10004: 'busy',
  10019: 'busy',
  10020: 'busy',
  10021: 'busy',
  20011: 'abroad',
  20800: 'abroad',
  20803: 'too-far',
  20801: 'no-route',
  20802: 'no-route',
};

export class AmapError extends Error {
  constructor(
    readonly kind: AmapFailure,
    /** 高德给的错误码和原因；没有连上、回的样子不对时没有 */
    readonly answer?: { infocode: string; reason: string },
  ) {
    super(kind);
    this.name = 'AmapError';
  }
}

export type Json = Readonly<Record<string, unknown>>;

export type AmapClient = {
  /** 请求一个接口，返回成功时的正文；请求多时先排队。查不成抛 AmapError，signal 中止时照原样抛出 */
  get(
    path: string,
    params: Readonly<Record<string, string>>,
    options: { key: string; signal: AbortSignal },
  ): Promise<Json>;
};

export type AmapClientOptions = {
  requester: Requester;
  /** 测试里指向本地的假高德 */
  origin?: string;
  /** 下面三样测试里改短 */
  requestMs?: number;
  paceMs?: number;
  retryMs?: number;
};

export function createAmapClient({
  requester,
  origin = defaultOrigin,
  requestMs = defaultRequestMs,
  paceMs = defaultPaceMs,
  retryMs = defaultRetryMs,
}: AmapClientOptions): AmapClient {
  const pace = createPace(perSecond, paceMs);

  async function once(url: URL, key: string, signal: AbortSignal): Promise<Json> {
    let status: number;
    let text: string;
    await pace(url.pathname, signal);
    try {
      const response = await requester.get(url, {
        // 指定了就只发一次，不会换着 User-Agent 重发、多占额度
        userAgent: defaultUserAgents[1]!,
        headers: { accept: 'application/json' },
        // 跳转会把带着 key 的请求带到别处
        followRedirects: false,
        timeoutMs: requestMs,
        signal,
      });
      status = response.status;
      ({ text } = await response.text());
    } catch (error) {
      if (signal.aborted) throw error;
      const timedOut = error instanceof FetchError && error.kind === 'timeout';
      throw new AmapError(timedOut ? 'timeout' : 'network');
    }
    const body = parseObject(text);
    const succeeded = textOf(body?.status) === '1';
    if (body && succeeded && status >= 200 && status < 300) return body;
    const infocode = textOf(body?.infocode);
    if (succeeded || infocode === undefined) throw new AmapError('network');
    // 先抹掉 key 再截短：截在 key 中间就认不出它了
    const reason = cut((textOf(body?.info) ?? infocode).split(key).join('***'), maxReasonChars);
    throw new AmapError(failures[infocode] ?? 'other', { infocode, reason });
  }

  return {
    async get(path, params, { key, signal }) {
      const url = new URL(path, origin);
      for (const [name, value] of Object.entries({ ...params, key })) {
        url.searchParams.set(name, value);
      }
      try {
        return await once(url, key, signal);
      } catch (error) {
        if (!(error instanceof AmapError) || error.kind !== 'busy') throw error;
      }
      await delay(retryMs, undefined, { signal });
      return once(url, key, signal);
    },
  };
}

/** 高德要的坐标：先换成它的坐标系，再写成「经度,纬度」，五位小数（约 1 米） */
export function locationParam(point: Point): string {
  const { latitude, longitude } = toAmap(point);
  return `${longitude.toFixed(5)},${latitude.toFixed(5)}`;
}

// ─── 读返回的正文 ───
// 没有值的一项，高德可能不给，也可能给空字符串（找地方、查路线）或空数组（逆地理编码），都当作没有

function parseObject(text: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 开头 max 个字，不切开 emoji 这类字 */
export const cut = (text: string, max: number) => [...text].slice(0, max).join('');

/** 一项文字，空白压成一个空格 */
export function textOf(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return undefined;
  return value.replace(/\s+/g, ' ').trim() || undefined;
}

/** 一项数（高德写成字符串），负数、不是数的当作没有 */
export function numberOf(value: unknown): number | undefined {
  const text = textOf(value);
  const number = text === undefined ? NaN : Number(text);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

export function objectOf(value: unknown): Json {
  return isObject(value) ? value : {};
}

export function listOf(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}
