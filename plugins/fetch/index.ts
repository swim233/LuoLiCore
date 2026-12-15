import {
  createRequester,
  defineTool,
  FetchError,
  ToolError,
  type FetchErrorKind,
  type Logger,
  type Requester,
  type ToolDefinition,
} from '@luoli/plugin-api';
import type { Context } from 'cordis';
import { z } from 'zod';
import { defaultJina } from './jina.js';
import { defaultMaxChars, fetchSummary, renderPage, truncatedNote } from './page.js';
import { readGeneric, type ReadOptions, type ReadResult, type RenderTrace } from './read.js';
import { checkRendering, type Renderer, type RenderingCheck } from './render.js';
import { siteHandlers, type SiteHandler } from './sites.js';

// fetch：读一个网址，转成 Markdown 交给模型（ADR-0007）。三项设置（ADR-0023、ADR-0025）：浏览器渲染的开关、
// r.jina.ai 退路的开关、单次返回的字数上限，插件从 apply 的 config 拿（ADR-0030：改了以后插件重新安装）。
// 浏览器渲染（ADR-0025）：本机有没有 obscura 和 bwrap 在模块里只查一次（第一次安装时），能用时才有渲染器

const description = [
  '此工具用于访问网址（http、https），工具会把网页转成 Markdown 返回给你。会话中有人发了链接、问到网页上的内容，或者需要某个网页上的信息时可以使用此工具。此工具不能搜索，只能读给定的网址；此工具无法访问内网地址。',
  '结果开头几行为元数据（URL、标题、长度等），`---` 之后是正文。正文太长时一次只给一段，头部「长度」一行给出接着读用的参数；offset 按同一个 mode 和 render 计，更换其中任何一个时从 0 读起。',
  '默认只取文章正文；要看评论区等正文以外的内容，用 mode: "page" 再次调用工具。',
  '部分网页须执行 JavaScript 才显示内容，工具认出时会自动在浏览器中渲染后再读取。结果中只有导航、「加载中」等，没有正文时，可以填写 render: true 再次调用。',
].join('\n');

const input = z.object({
  url: z.string().describe('此处填写目标网址；未填写协议时默认为 https'),
  offset: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe(
      '从正文的第几个字符开始读取，默认为 0；接着读时用上次结果头部给的值，切换 mode 时需要重新将此参数设置为 0',
    ),
  mode: z
    .enum(['article', 'page'])
    .default('article')
    .describe('article：只取文章正文（默认）；page：整页，含评论区等正文以外的内容'),
  render: z
    .boolean()
    .default(false)
    .describe(
      '是否在浏览器中执行网页的 JavaScript 后再读取，默认为 false。较慢，仅在上次的结果中没有正文时填写 true',
    ),
});

// 请求器的错误换成模型看到的说明；aborted（核心的中止或工具超时）不在这里，照原样抛出
const fetchErrorTexts: Record<Exclude<FetchErrorKind, 'aborted'>, string> = {
  'invalid-url': '网址无效',
  protocol: '仅支持 http 和 https',
  blocked: '无法访问内网地址',
  redirects: '抓取失败：跳转次数过多',
  network: '抓取失败：网络错误',
  // 只有 r.jina.ai 的请求带时限，它的超时在 jina.ts 里按失败处理；这里只是兜底
  timeout: '抓取失败：网络错误',
};

export type FetchToolOptions = {
  /** 请求器；不给时在第一次调用时建一个，之后复用。测试里传放行本机地址的 */
  requester?: Requester;
  /** r.jina.ai 的地址，后面直接接完整网址。测试里指向本地服务 */
  jinaReader?: string;
  /** r.jina.ai 的单次时限（毫秒），默认 20 秒 */
  jinaTimeoutMs?: number;
  /** 站点处理器清单，默认 sites.ts 里的 */
  sites?: readonly SiteHandler[];
  /** 此刻的浏览器渲染器（ADR-0025）；没有时（没查到、测试里没给）不渲染 */
  renderer?: () => Renderer | undefined;
  /** 设置项「浏览器渲染」：关着时不渲染。默认开 */
  render?: boolean;
  /** 设置项「r.jina.ai 退路」：关着时不交给 r.jina.ai。默认开 */
  jina?: boolean;
  /** 设置项「单次返回的字数上限」，默认 defaultMaxChars */
  maxChars?: number;
  /**
   * 工具的时间限制（毫秒），默认 60 秒。渲染、交给 r.jina.ai 都看它剩下多少（见 read.ts 的 deadline）。测试里改短
   */
  timeoutMs?: number;
  /** 量剩下的时间用的时钟，默认 Date.now。测试里换成假的 */
  now?: () => number;
};

/** 抓取网页的时间限制：直接请求、浏览器渲染（最多 35 秒）、r.jina.ai（最多 20 秒，看剩下的时间）一路走下来 */
export const fetchTimeoutMs = 60_000;

/** 浏览器渲染的开关（设置项，ADR-0025） */
export const renderSetting = 'FETCH_RENDER';
/** r.jina.ai 退路的开关（设置项） */
export const jinaSetting = 'FETCH_JINA';
/** 单次返回的字数上限（设置项） */
export const maxCharsSetting = 'FETCH_MAX_CHARS';

/** 造一个 fetch 工具。插件的 apply 照 config 造 */
export function createFetchTool({
  requester,
  jinaReader = defaultJina.reader,
  jinaTimeoutMs = defaultJina.timeoutMs,
  sites = siteHandlers,
  renderer = () => undefined,
  render: renderOn = true,
  jina: jinaOn = true,
  maxChars = defaultMaxChars,
  timeoutMs = fetchTimeoutMs,
  now = Date.now,
}: FetchToolOptions = {}): ToolDefinition {
  let shared = requester;
  return defineTool({
    name: 'fetch',
    title: '抓取网页',
    description,
    input,
    timeoutMs,
    // 网址加页面标题；带图片的结果给的是它的文字部分，开头同样是元数据
    summary: ({ input: { url }, output }) =>
      fetchSummary(url, typeof output === 'string' ? output : undefined),
    async execute({ url: raw, offset, mode, render }, ctx) {
      // 到这个时刻核心就以超时中止这次调用：渲染、r.jina.ai 都只用剩下的时间
      const deadline = now() + timeoutMs;
      const currentRenderer = renderOn ? renderer() : undefined;
      const trace: RenderTrace = {};
      const options: ReadOptions = {
        requester: (shared ??= createRequester()),
        jina: jinaOn && { reader: jinaReader, timeoutMs: jinaTimeoutMs },
        signal: ctx.abortSignal,
        mode,
        ...(currentRenderer ? { renderer: currentRenderer } : {}),
        ...(render ? { asked: true } : {}),
        trace,
        deadline,
        now,
      };
      let result: ReadResult;
      let output: Awaited<ReturnType<typeof renderPage>>;
      try {
        const url = normalizeUrl(raw);
        // 她要求渲染时不走站点处理器，直接进通用流程
        result =
          (render ? undefined : await fromSites(url, sites, options, ctx.logger)) ??
          (await readGeneric(url, options));
        output = renderPage(result.page, offset, maxChars);
      } catch (error) {
        const failure =
          error instanceof FetchError && error.kind !== 'aborted'
            ? new ToolError(fetchErrorTexts[error.kind])
            : error;
        // 说明文字里没有 URL 与网页内容
        // 渲染的几项（渲染过才有）
        if (failure instanceof ToolError) {
          ctx.logger.info({ mode, reason: failure.message, ...trace }, 'fetch.failed');
        }
        throw failure;
      }
      // 不记 URL、标题与内容；渲染过时另记是自动的还是她要求的、用时、失败的类别
      const { page, status, truncated, jina } = result;
      ctx.logger.info(
        {
          method: page.method,
          status,
          mode,
          contentLength: 'content' in page ? page.content.length : undefined,
          truncated,
          jina,
          ...trace,
        },
        'fetch.done',
      );
      return output;
    },
  });
}

// ─── 插件（ADR-0030）───

export const name = 'fetch';

/** 三项设置；整个对象的 meta 是面板里这一组的名称和简介 */
export const Config = z
  .object({
    [renderSetting]: z.boolean().default(true).meta({
      title: '浏览器渲染',
      description:
        '页面须执行 JavaScript 才显示内容时，用 obscura 在本机渲染后再读取。须安装 obscura 和 bwrap。',
    }),
    [jinaSetting]: z.boolean().default(true).meta({
      title: 'r.jina.ai 退路',
      description: '浏览器渲染失败或不可用时，将网址交给 r.jina.ai 读取。',
    }),
    [maxCharsSetting]: z.int().min(2000).max(100_000).default(defaultMaxChars).meta({
      title: '单次返回的字数上限',
      description: '正文超过此长度时分段返回。',
      unit: '字符',
      step: 1000,
    }),
  })
  .meta({ title: '抓取网页', description: '读取网页、GitHub 与维基百科的内容，转换为 Markdown。' });

export type Config = z.output<typeof Config>;

export const inject = ['tools', 'statuses'];

// 本机的浏览器渲染在模块里只查一次（第一次安装时开始；按新的配置重新安装时直接用结果）。不能用时的提示只打一次
let rendering: Promise<RenderingCheck> | undefined;
let noticed = false;

/**
 * 查过浏览器渲染（状态报给「浏览器渲染」那一项），注册 fetch 工具。请求器安装时建、卸载时关（宿主先等进行中的
 * 抓取做完再撤销）
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const check = await (rendering ??= checkRendering());
  ctx.statuses.set(renderSetting, check.status);
  if (check.notice && !noticed) {
    noticed = true;
    ctx.statuses.notice(check.notice);
  }
  const requester = createRequester();
  ctx.effect(() => () => void requester.close(), 'fetch.requester');
  ctx.tools.register(
    createFetchTool({
      requester,
      renderer: () => check.renderer,
      render: config[renderSetting],
      jina: config[jinaSetting],
      maxChars: config[maxCharsSetting],
    }),
  );
}

/** 去掉首尾空白；没写协议的（example.com/a、www.example.com）补成 https */
function normalizeUrl(raw: string): URL {
  const text = raw.trim();
  // 冒号后面是数字的是端口（example.com:8080），不是协议
  const withScheme = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ToolError('网址无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ToolError('仅支持 http 和 https');
  }
  return url;
}

/**
 * 第一个认得这个网址的站点处理器来处理；它不处理或失败时返回 undefined，走通用流程。
 * 每次记一条 fetch.site：处理器名字与结果（用了、不处理、失败），不记网址与内容
 */
async function fromSites(
  url: URL,
  sites: readonly SiteHandler[],
  { requester, signal, mode }: ReadOptions,
  logger: Logger,
): Promise<ReadResult | undefined> {
  const site = sites.find((handler) => handler.matches(url));
  if (!site) return undefined;
  try {
    const page = await site.read(url, { requester, signal, mode, logger });
    logger.info({ site: site.name, outcome: page ? 'used' : 'declined' }, 'fetch.site');
    return page && { page, truncated: page.notes.includes(truncatedNote), jina: false };
  } catch (error) {
    if (signal.aborted) throw error;
    logger.info({ site: site.name, outcome: 'failed' }, 'fetch.site');
    return undefined;
  }
}
