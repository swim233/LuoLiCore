// 连模型的请求自报的 User-Agent。在 fetch 里换，不写进交给 SDK 的 headers：SDK 会往后接自己的几段，最后一段到调用
// fetch 时才接上

const defaultUserAgent = 'LuoLiCore/1.0';

/**
 * 包住发请求用的 fetch（不给时用全局的，到调用时才取）：请求头里的 User-Agent 整个换成附加请求头 headers 里写的
 * （名称不分大小写），没写时是默认的；别的不动。请求头从 init 里取，不看 Request 对象上的
 */
export function withUserAgent(
  fetch?: typeof globalThis.fetch,
  headers?: Readonly<Record<string, string>>,
): typeof globalThis.fetch {
  return async (input, init) => {
    const sent = new Headers(init?.headers);
    sent.set('user-agent', new Headers(headers).get('user-agent') ?? defaultUserAgent);
    return (fetch ?? globalThis.fetch)(input, { ...init, headers: sent });
  };
}
