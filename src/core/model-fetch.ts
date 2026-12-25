// 发给模型来源的请求（聊天、测试连接、上传图片、获取模型列表）用的 fetch：就是全局的，只有重定向自己管。全局的那个会跟到
// 别的主机去，Authorization 去掉了，附加请求头和对话却照样发过去；http 转到同一主机的 https 时又把 Authorization 去掉，
// 跟过去也是 401

const redirectStatuses: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** 最多跟几次，同 fetch */
const maxRedirects = 20;

/** 说明请求体的请求头：改成 GET 时去掉，同 fetch */
const bodyHeaders = [
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-type',
];

/**
 * 重定向到同一主机才跟过去，请求头全都带着（见 redirectTarget）；不跟的、跟满次数的，把那个重定向的回应原样交出去，
 * 状态码不是 2xx，调用方照失败处理。方法、请求头、请求体从 init 里取，不看 Request 对象上的
 */
export const modelFetch: typeof globalThis.fetch = async (input, init) => {
  let sent: RequestInit = { ...init, redirect: 'manual' };
  let response = await globalThis.fetch(input, sent);
  let from = input instanceof Request ? input.url : input;
  for (let count = 0; count < maxRedirects; count++) {
    const to = redirectTarget(new URL(from), response);
    if (!to) break;
    // 正文用不上：放掉这个连接，放的时候出错不要紧
    void response.body?.cancel().catch(() => {});
    if (becomesGet(response.status, sent.method)) sent = asGet(sent);
    response = await globalThis.fetch(to, sent);
    from = to;
  }
  return response;
};

/**
 * 要跟到哪里：主机名和端口都没变才跟。http 转 https 也跟，端口从默认的换成默认的（80 到 443）算没变；https 退回 http 不跟，
 * key 会明文发出去。不是重定向、没写去哪里、写的不是地址时，也不跟
 */
function redirectTarget(from: URL, { status, headers }: Response): URL | undefined {
  const location = headers.get('location');
  if (!redirectStatuses.has(status) || location === null) return undefined;
  const to = URL.parse(location, from.href);
  if (!to || to.hostname !== from.hostname) return undefined;
  const upgraded = from.protocol === 'http:' && to.protocol === 'https:';
  if (to.protocol !== from.protocol && !upgraded) return undefined;
  const samePort = portOf(to) === portOf(from) || (upgraded && !to.port && !from.port);
  if (!samePort) return undefined;
  // fetch 不收带着用户名、密码的地址
  to.username = '';
  to.password = '';
  return to;
}

/** 端口；默认的那个 URL 上是空的 */
const portOf = ({ port, protocol }: URL): string => port || (protocol === 'https:' ? '443' : '80');

/** 301、302 把 POST 变成 GET，303 把别的方法都变成 GET，同 fetch */
const becomesGet = (status: number, method = 'GET'): boolean =>
  status === 303 ? !['GET', 'HEAD'].includes(method) : status < 303 && method === 'POST';

function asGet(init: RequestInit): RequestInit {
  const headers = new Headers(init.headers);
  for (const name of bodyHeaders) headers.delete(name);
  return { ...init, method: 'GET', headers, body: null };
}
