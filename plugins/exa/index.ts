import { z } from 'zod';
import {
  createRequester,
  definePlugin,
  defineTool,
  FetchError,
  ToolError,
  type FetchResponse,
  type Plugin,
  type Requester,
  type ToolDefinition,
  type ToolProbe,
  type ToolSettingValue,
} from '../../src/plugin-api.js';
import {
  formatResults,
  historyOf,
  parseResponse,
  resultCount,
  searchRequest,
  statusError,
  collapse,
  withoutKey,
} from './search.js';

// 在线搜索（ADR-0023）：经 Exa 的搜索接口（POST /search）搜网页，结果每条带标题、网址、发布日期和摘录。
// 搜索类型固定 auto；结果条数、每日搜索上限是插件的两项设置。给模型看的字是用户逐段审过的（.grill/tool-settings/
// final.md），改之前先问

/** Exa 的搜索接口 */
export const defaultEndpoint = 'https://api.exa.ai/search';

/** API key（凭据） */
export const keyName = 'EXA_API_KEY';
/** 结果条数（设置项） */
export const resultsSetting = 'EXA_RESULTS';
/** 每日搜索上限（设置项） */
export const maxSearchesSetting = 'EXA_MAX_SEARCHES_PER_DAY';
/** 结果条数的默认值 */
export const defaultResults = 5;

/** 响应最多读 1 MB */
const maxResponseBytes = 1024 * 1024;

const description = [
  '此工具用于在线搜索网页。需要新近的信息、需要查证，或有人要求查找资料时使用；已知网址时用 fetch 直接读取。',
  '结果为若干条网页，每条给出标题、网址、发布日期和与查询相关的原文摘录。摘录不足以回答时，用 fetch 读取对应的网址。',
  '查询使用哪种语言，结果多为哪种语言；需要英文资料时用英文填写 query。',
].join('\n');

const input = z.object({
  query: z.string().describe('查询内容。填写一句完整的话，写清要找什么，不要只列关键词'),
  objective: z
    .string()
    .describe('此次搜索的目的。说明希望排在前面的是哪一类网页，如官方文档、新闻报道、原始数据'),
  domains: z
    .array(z.string())
    .optional()
    .describe('仅在这些网站中搜索。填写域名，如 github.com；可选'),
  exclude_domains: z.array(z.string()).optional().describe('不要这些网站的结果。填写域名；可选'),
  after: z.string().optional().describe('仅要此日期及之后发布的网页，格式为 YYYY-MM-DD；可选'),
  before: z.string().optional().describe('仅要此日期及之前发布的网页，格式为 YYYY-MM-DD；可选'),
  country: z
    .string()
    .optional()
    .describe('结果偏向的国家或地区。填写两个字母的代码，如 CN、US、JP；可选'),
});

export type ExaOptions = {
  /** 请求器；不给时在第一次用时建一个，之后复用。测试里传放行本机地址的 */
  requester?: Requester;
  /** Exa 的搜索接口的地址。测试里指向本地服务 */
  endpoint?: string;
};

/** 发一次搜索：POST，带 key，不跟随跳转 */
function post(
  requester: Requester,
  endpoint: string,
  key: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<FetchResponse> {
  return requester.post(endpoint, {
    headers: {
      'x-api-key': key,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(body),
    signal,
  });
}

/** 设置项「结果条数」此刻的值；没有时（测试直接调用）用默认值 */
function resultsOf(settings: Readonly<Record<string, ToolSettingValue>> | undefined): number {
  const value = settings?.[resultsSetting];
  return typeof value === 'number' ? value : defaultResults;
}

/**
 * 造在线搜索的工具和它的测试办法（共用请求器和地址）。exa 插件里用的是默认参数造的那一份（exaPlugin）
 */
export function createExaParts({ requester, endpoint = defaultEndpoint }: ExaOptions = {}): {
  tool: ToolDefinition;
  probe: ToolProbe;
} {
  let shared = requester;
  const requesterOf = () => (shared ??= createRequester());

  const tool = defineTool({
    name: 'web_search',
    title: '在线搜索',
    description,
    input,
    env: [keyName],
    timeoutMs: 30_000,
    // 以后的回复里每条只留标题和网址
    history: ({ output }) => historyOf(output),
    // 调用时、出错时是查询内容；完成时另带几条结果
    summary: ({ input: { query }, output }) =>
      typeof output === 'string'
        ? `${collapse(query)} · ${resultCount(output)} 条结果`
        : collapse(query),
    async execute(raw, ctx) {
      // 先查她填的（填错了不占计数、不发请求），再占计数，再发请求
      const body = searchRequest(raw, resultsOf(ctx.settings));
      const key = ctx.env[keyName];
      const started = performance.now();
      // 每次搜索一行：成没成、用时、几条、花费、状态码或错误的类别、requestId；不记查询内容、域名、结果
      const log = (fields: Record<string, unknown>) =>
        ctx.logger.info(
          { ...fields, durationMs: Math.round(performance.now() - started) },
          'exa.search',
        );
      const { quota } = ctx;
      if (quota && !quota.take()) {
        log({ ok: false, errorType: 'quota' });
        throw new ToolError(`今日搜索次数已用完（每天最多 ${quota.limit()} 次），请明天再试`);
      }

      let status: number;
      let text: string;
      let headerId: string | null;
      try {
        const response = await post(requesterOf(), endpoint, key, body, ctx.abortSignal);
        status = response.status;
        headerId = response.headers.get('x-request-id');
        ({ text } = await response.text({ maxBytes: maxResponseBytes }));
      } catch (error) {
        // 核心的中止、工具超时照原样抛出
        if (ctx.abortSignal.aborted || (error instanceof FetchError && error.kind === 'aborted')) {
          log({ ok: false, errorType: 'aborted' });
          throw error;
        }
        log({ ok: false, errorType: error instanceof FetchError ? error.kind : 'network' });
        throw new ToolError('搜索失败：网络错误');
      }

      if (status < 200 || status > 299) {
        log({ ok: false, status, ...requestIdOf(text, headerId) });
        throw statusError(status, text, key);
      }
      const parsed = parseResponse(text);
      if (!parsed) {
        log({ ok: false, status, errorType: 'invalid-response', ...requestIdOf(text, headerId) });
        throw new ToolError('搜索失败：网络错误');
      }
      if (parsed.warnings.length > 0) ctx.logger.warn({ codes: parsed.warnings }, 'exa.warnings');
      log({
        ok: true,
        status,
        results: parsed.results.length,
        ...(parsed.cost !== undefined ? { cost: parsed.cost } : {}),
        ...((parsed.requestId ?? headerId) ? { requestId: parsed.requestId ?? headerId } : {}),
      });
      // notices 是 Exa 写的话，给她看之前和 400 的原因一样抹掉 key
      return formatResults({
        results: parsed.results,
        notices: parsed.notices.map((message) => withoutKey(message, key)),
      });
    },
  });

  // 测试凭据：发一次最小的搜索（只要 1 条、不带摘录），占一次计数
  const probe: ToolProbe = {
    tool: 'web_search',
    async run({ env, signal, quota }) {
      if (quota && !quota.take()) throw new ToolError('今日搜索次数已用完');
      let response: FetchResponse;
      try {
        response = await post(
          requesterOf(),
          endpoint,
          env[keyName]!,
          { query: 'test', type: 'auto', numResults: 1 },
          signal,
        );
        await response.discard();
      } catch (error) {
        if (signal.aborted) throw error;
        throw new ToolError(
          error instanceof FetchError && error.kind === 'timeout' ? '请求超时' : '网络错误',
        );
      }
      if (response.status < 200 || response.status > 299) {
        throw new ToolError(`请求失败（${response.status}）`);
      }
    },
  };

  return { tool, probe };
}

/** 错误体或响应头里的 requestId（记日志用） */
function requestIdOf(text: string, header: string | null): { requestId?: string } {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === 'object' && body !== null && 'requestId' in body) {
      const { requestId } = body;
      if (typeof requestId === 'string') return { requestId };
    }
  } catch {
    // 不是 JSON
  }
  return header ? { requestId: header } : {};
}

/** 照选项造 exa 插件（测试里换请求器和地址） */
export function createExaPlugin(options: ExaOptions = {}): Plugin {
  const { tool, probe } = createExaParts(options);
  return definePlugin({
    name: 'exa',
    title: '在线搜索',
    summary: '经 Exa 搜索网页，返回标题、网址与摘录。',
    credentials: [{ name: keyName, title: 'API key', secret: true }],
    settings: [
      {
        name: resultsSetting,
        title: '结果条数',
        desc: '每次搜索返回的条数。',
        kind: 'int',
        default: defaultResults,
        min: 1,
        max: 10,
      },
      {
        name: maxSearchesSetting,
        title: '每日搜索上限',
        desc: '到达后当天不再搜索。',
        kind: 'int',
        default: 50,
        min: 1,
        max: 100_000,
        unit: '次',
      },
    ],
    tools: [tool],
    quotas: [{ tool: 'web_search', setting: maxSearchesSetting, title: '今日搜索' }],
    probes: [probe],
  });
}

/** exa 插件：只有在线搜索这一个工具。列进插件清单 plugins/index.ts */
export const exaPlugin = createExaPlugin();
