import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { closeAll, serve, trialPlugin } from '../../src/plugin-test-api.js';

// 在线搜索的设置项从设置交到工具（ADR-0030）：照核心服务的接法装上插件（设置文件里写了结果条数），调它注册的工具。
// 插件安装时自己建请求器、发往 Exa：这里把请求器换成只放行本机、发往本地假 Exa 的那一个，不访问外网

const exa = vi.hoisted(() => ({ origin: '' }));

vi.mock('@luoli/plugin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@luoli/plugin-api')>();
  return {
    ...actual,
    createRequester: () => {
      const requester = actual.createRequester({
        isBlocked: (address: string) => address !== '127.0.0.1',
      });
      return {
        ...requester,
        post: (url: string | URL, options: Parameters<typeof requester.post>[1]) =>
          requester.post(new URL(new URL(url).pathname, exa.origin), options),
      };
    },
  };
});

afterEach(closeAll);

const key = 'exa-key-0123456789abcdef';

it('设置文件里的结果条数交到工具：请求体的 numResults 照它', async () => {
  const bodies: unknown[] = [];
  const server = await serve((request, response) => {
    let raw = '';
    request.on('data', (chunk: Buffer) => (raw += chunk.toString()));
    request.on('end', () => {
      bodies.push(JSON.parse(raw));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ requestId: 'req-1', results: [] }));
    });
  });
  exa.origin = server.origin;
  const trial = await trialPlugin(new URL('.', import.meta.url), {
    file: { EXA_API_KEY: key, EXA_RESULTS: '3' },
  });
  onTestFinished(() => trial.dispose());
  const tool = trial.plugin()!.tools.find(({ name }) => name === 'web_search')!;

  await tool.execute(tool.input.parse({ query: '洛璃', objective: '测试' }), {
    conversation: {},
    replyId: 'r1',
    triggers: [],
    abortSignal: new AbortController().signal,
    logger: { info() {}, warn() {}, error() {} },
    env: { EXA_API_KEY: key },
  });

  expect(bodies).toEqual([expect.objectContaining({ numResults: 3 })]);
});
