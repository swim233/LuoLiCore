import { afterEach, beforeEach, vi } from 'vitest';
import { createClient, type Fetch } from './client.js';

// CLI 的测试共用的东西：抓 stdout、stderr，连测试用的核心服务（src/server/test-kit.ts 的 testService，app.request，
// 不起端口）。这里只引 CLI 自己的代码：服务由测试文件建好交进来

/**
 * 抓输出：返回的数组按写入的先后记下 stdout、stderr（stderr 的加 [err] 前缀）。每条用例前清空、设 NO_COLOR，
 * 用例结束后换回（restoreAllMocks、unstubAllEnvs）。在测试文件的最外层调
 */
export function captureOutput(): string[] {
  const output: string[] = [];
  beforeEach(() => {
    output.length = 0;
    vi.stubEnv('NO_COLOR', '1');
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      output.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      output.push(`[err]${String(chunk)}`);
      return true;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  return output;
}

/** 测试用的核心服务里 CLI 用到的两样：只带 Host、不带凭证的请求，这次的 CLI 令牌 */
type Service = {
  bare(path: string, init?: RequestInit): Response | Promise<Response>;
  cliToken: string;
};

/**
 * 网络的开关，测试随时改：down 为真时像服务没在运行（连不上）；ignoreAbort 为真时中止接口什么也不做；
 * breakAfter 给了时，回复的流读到含这段文字的数据后像连接断了一样出错
 */
export type TestNet = { down: boolean; ignoreAbort: boolean; breakAfter?: string };

/**
 * 连 service 的 fetch：请求交给 service.bare（令牌由 CLI 自己读、自己带），照 net 模拟连不上、断流；
 * 已经中止的请求像真的 fetch 一样抛出中止的原因
 */
export function serviceFetch(service: Service): { fetch: Fetch; net: TestNet } {
  const net: TestNet = { down: false, ignoreAbort: false };
  const fetch: Fetch = async (url, init = {}) => {
    if (init.signal?.aborted) throw init.signal.reason;
    if (net.down) throw new TypeError('fetch failed');
    const path = new URL(url).pathname;
    if (net.ignoreAbort && path.endsWith('/abort')) return Response.json({ aborted: false });
    const response = await service.bare(path, init);
    const breakAfter = net.breakAfter;
    if (!breakAfter || !response.body) return response;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          const read = await reader.read();
          if (read.done) return controller.close();
          controller.enqueue(read.value);
          if (decoder.decode(read.value).includes(breakAfter)) {
            controller.error(new TypeError('terminated'));
            void reader.cancel();
          }
        },
      }),
      { status: response.status, headers: response.headers },
    );
  };
  return { fetch, net };
}

/** 连 service 的 CLI 客户端：port 是测试服务的端口（testPort），令牌给这次服务的 */
export function serviceClient(service: Service, port: number, fetch: Fetch) {
  return createClient({
    port,
    fetch,
    tokenPath: 'data/cli-token',
    readToken: async () => service.cliToken,
  });
}
