/* 登录有没有丢的「报警口」：集中的请求（api.ts 的 request）、对话的传输、实时事件断开时调；真正的判断在 session.ts（查一次 GET /api/auth）。
   这里只放不依赖别的模块的几样，免得请求层反过来依赖会话层（会话层要引数据源、草稿这些模块，会绕成环）。 */

let handler: (() => void) | null = null;

/** session.ts 启动时装上：登录可能丢了时做什么 */
export function setLoginCheck(fn: (() => void) | null) {
  handler = fn;
}

/** 登录可能丢了（收到 401、实时事件断了）：交给会话层查一次，不在这里下结论；没装会话层（测试、开发模式）时什么都不做 */
export function loginMaybeLost() {
  handler?.();
}

/** 和 fetch 一样，只是收到 401 时报警（登录被撤掉、过期都表现为 401）。登录、改密码这些自己判断状态码的接口不走它 */
export async function guardedFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status === 401) loginMaybeLost();
  return res;
}

/* 自己发起的会改变登录的请求（改密码换了 cookie、退出登录、删掉当前用的那把通行密钥）进行时，别的请求可能带着旧 cookie 得 401、
   实时事件可能被核心服务断开：查登录状态前要等这些请求结束（那时 cookie 已经是新的、或者登录确实没了），免得把改密码误当成登录失效 */
const holds = new Set<Promise<unknown>>();

/** 登记一个会改变登录的请求；原样返回它 */
export function holdChecks<T>(p: Promise<T>): Promise<T> {
  holds.add(p);
  const release = () => void holds.delete(p);
  p.then(release, release);
  return p;
}

/** 等到登记过的请求都结束（成败不论） */
export async function heldChecks(): Promise<void> {
  while (holds.size) await Promise.allSettled([...holds]);
}
