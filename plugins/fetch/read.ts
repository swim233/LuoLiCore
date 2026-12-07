import {
  decodeText,
  describeImage,
  imageSize,
  isSupportedImage,
  ToolError,
  type FetchResponse,
  type Requester,
} from '../../src/plugin-api.js';
import { convertHtml, isPoorConversion, type Converted, type FetchMode } from './convert.js';
import { readViaJina, type JinaOptions } from './jina.js';
import { truncatedNote, type Page } from './page.js';
import type { RenderedPage, Renderer, RenderFailure } from './render.js';

export type ReadOptions = {
  requester: Requester;
  /**
   * r.jina.ai 退路；false 是关着（设置项 FETCH_JINA）：要走退路的照「r.jina.ai 也没取到」处理，只是三个
   * User-Agent 都被拒时的那句话不提 r.jina.ai（就是 HTTP 出错的那句）
   */
  jina: JinaOptions | false;
  signal: AbortSignal;
  mode: FetchMode;
  /** 浏览器渲染器（ADR-0025）；开关关着、启动时没找到程序时没有 */
  renderer?: Renderer;
  /** 她填了 render: true：是 HTML 就渲染，不看本地转出的够不够长 */
  asked?: boolean;
  /** 渲染的情况，读的过程中填上，记日志用（出错时也记） */
  trace?: RenderTrace;
  /**
   * 这次调用最晚到什么时候（now() 的毫秒数；工具的时间限制）。给了时，渲染和 r.jina.ai 只用剩下的时间，
   * 剩下的不够时不做（见 renderIfWanted、viaJina）
   */
  deadline?: number;
  /** 量剩下的时间用的时钟，默认 Date.now。测试里换成假的 */
  now?: () => number;
};

/** 渲染、交给 r.jina.ai 以后留给收尾（转换、拼结果）的时间 */
const reserveMs = 2_000;
/** 剩下的时间（减去 reserveMs）不到这么多就不渲染、不交给 r.jina.ai */
const minStepMs = 5_000;

/** 这一步能用多久：剩下的时间减去 reserveMs，不超过 cap；不到 minStepMs 时是 undefined（不做这一步） */
function stepBudget({ deadline, now = Date.now }: ReadOptions, cap: number): number | undefined {
  if (deadline === undefined) return cap;
  const left = deadline - now() - reserveMs;
  return left < minStepMs ? undefined : Math.min(cap, left);
}

/**
 * 渲染的情况（记日志用，不含网址与内容）：render 是自动渲染的还是她要求的（没渲染时没有）；renderMs 渲染用时；
 * renderFailure 渲染失败的类别（她要求了但渲染不可用时是 unavailable）
 */
export type RenderTrace = {
  render?: 'auto' | 'asked';
  renderMs?: number;
  renderFailure?: RenderFailure;
};

/** 读的结果，连同记日志用的几项（不含 URL 与内容） */
export type ReadResult = {
  page: Page;
  /** 通用流程里网页的 HTTP 状态码；站点处理器的结果没有 */
  status?: number;
  /** 正文超过 5 MB 被截短 */
  truncated: boolean;
  /** 用了 r.jina.ai */
  jina: boolean;
};

// 已知的验证页：2xx，但最终 URL 是这些，说明网站要求验证，内容读不到。以后按实际加
const challengePages: Array<(url: URL) => boolean> = [
  // 微信公众号
  (url) => url.pathname.includes('/mp/wappoc_appmsgcaptcha'),
];

const commentsNote = '页面里有评论区，要看用 mode=page';
const javaScriptNote = '页面可能要 JavaScript 才能显示';
// 浏览器渲染（ADR-0025）的几句提示（.grill/obscura/final.md 的原文）
const stillPoorNote = '浏览器渲染后仍未读到正文';
const renderFailedNote = '浏览器渲染失败，以下是直接读取的内容';
const renderUnavailableNote = '浏览器渲染不可用，以下是直接读取的内容';
const stillPoorDirectNote = '浏览器渲染后仍未读到正文，以下是直接读取的内容';

/**
 * 通用流程：请求网页，按内容类型处理。HTML 转出的太差、或被拒时，先在浏览器里渲染（有渲染器时，ADR-0025），
 * 还不行再交给 r.jina.ai。她要求渲染（asked）时，是 HTML 就渲染
 */
export async function readGeneric(url: URL, options: ReadOptions): Promise<ReadResult> {
  const response = await options.requester.get(url, { signal: options.signal });
  const { status } = response;
  if (response.rejected) {
    await response.discard();
    // 三个 User-Agent 都被拒：没有本地内容，先渲染；渲染出来的不够好时交给 jina，jina 也失败时用渲染出来的
    // （有内容的话），没有就报最后一次的状态码；退路关着时就是 HTTP 出错的那句话
    const rendered = await renderIfWanted(response.url, options);
    if (rendered?.kind === 'done' && rendered.converted && isGood(rendered.converted)) {
      return renderedResult(rendered, [], status);
    }
    return viaJina(
      response.url,
      status,
      rendered?.kind === 'done' && rendered.converted?.markdown
        ? () => renderedResult(rendered, [stillPoorNote], status)
        : undefined,
      options,
      options.jina ? `抓取失败：HTTP ${status}（r.jina.ai 也没取到）` : `抓取失败：HTTP ${status}`,
    );
  }
  if (status < 200 || status > 299) {
    await response.discard();
    throw new ToolError(`抓取失败：HTTP ${status}`);
  }
  if (isChallenge(response.url)) {
    await response.discard();
    throw new ToolError('网站要求验证，读不到');
  }

  const textual = (
    truncated: boolean,
    page: Pick<Page, 'title' | 'method'> & { content: string },
  ): ReadResult => ({
    page: { url: response.url, notes: truncated ? [truncatedNote] : [], ...page },
    status,
    truncated,
    jina: false,
  });

  switch (contentKind(response.mimeType)) {
    case 'markdown': {
      const { text, truncated } = await response.text();
      return textual(truncated, {
        title: markdownTitle(text),
        method: '服务端提供的 Markdown',
        content: text,
      });
    }
    case 'text': {
      const { text, truncated } = await response.text();
      return textual(truncated, { method: '纯文本', content: text });
    }
    case 'json': {
      const { text, truncated } = await response.text();
      return textual(truncated, { method: 'JSON', content: prettyJson(text) });
    }
    case 'html': {
      const { text, truncated } = await response.text();
      return fromHtml(text, truncated, response.url, status, options);
    }
    case 'unknown': {
      // 没写类型：看开头像不像 HTML；不含 NUL 字节就当纯文本
      const { bytes, truncated } = await response.bytes();
      const { text } = decodeText(bytes, null, truncated);
      if (/^\s*<(?:!doctype\s+html|html)[\s>]/i.test(text)) {
        return fromHtml(text, truncated, response.url, status, options);
      }
      if (!bytes.includes(0)) return textual(truncated, { method: '纯文本', content: text });
      return other(response, status);
    }
    case 'image':
      return readImage(response, status);
    case 'other':
      await response.discard();
      return other(response, status);
  }
}

type ContentKind = 'markdown' | 'text' | 'json' | 'html' | 'image' | 'unknown' | 'other';

// 交给模型看的图片类型；其他图片（SVG、BMP、AVIF……）只给一行说明
const modelImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
// 图片最多读这么多，再大的不交给模型
const maxImageBytes = 10 * 1024 * 1024;

// 按纯文本原样给模型的非 text/* 类型（text/* 除 HTML、Markdown 外都是纯文本）
const textTypes = new Set([
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
]);

// 顺序要紧：application/xhtml+xml 是 HTML、image/svg+xml 是图片，不按 *+xml 当纯文本
function contentKind(mimeType: string | undefined): ContentKind {
  if (mimeType === undefined) return 'unknown';
  if (mimeType.startsWith('image/')) return modelImageTypes.has(mimeType) ? 'image' : 'other';
  if (mimeType === 'text/html' || mimeType === 'application/xhtml+xml') return 'html';
  if (mimeType === 'text/markdown' || mimeType === 'text/x-markdown') return 'markdown';
  if (mimeType === 'application/json' || mimeType.endsWith('+json')) return 'json';
  // CSV、XML（含 RSS、Atom）、脚本等文本
  if (mimeType.startsWith('text/') || mimeType.endsWith('+xml') || textTypes.has(mimeType)) {
    return 'text';
  }
  return 'other';
}

/**
 * 图片：不超过 10 MB 时读出来交给模型看，结果是头部加一行说明（类型、宽高、大小）。
 * 超过 10 MB（声明的或读到的）、或者文件头与类型不符时，只给一行说明
 */
async function readImage(response: FetchResponse, status: number): Promise<ReadResult> {
  const mediaType = response.mimeType!;
  const declared = contentLength(response);
  const line = (summary: string): ReadResult => ({
    page: { url: response.url, method: '图片', notes: [], summary },
    status,
    truncated: false,
    jina: false,
  });
  const size = declaredSize(response);
  const tooLarge = () =>
    line(`[图片超过 10 MB，没有交给模型：${mediaType}${size === undefined ? '' : `，${size}`}]`);
  if (declared !== undefined && declared > maxImageBytes) {
    await response.discard();
    return tooLarge();
  }
  const { bytes, truncated } = await response.bytes({ maxBytes: maxImageBytes });
  if (truncated) return tooLarge();
  if (!isSupportedImage({ data: bytes, mediaType })) {
    return line(`[图片无法识别：${mediaType}，${formatSize(bytes.length)}]`);
  }
  return {
    page: {
      url: response.url,
      method: '图片',
      notes: [],
      summary: describeImage({ mediaType, ...imageSize(bytes), bytes: bytes.length }),
      image: { data: bytes, mediaType },
    },
    status,
    truncated: false,
    jina: false,
  };
}

/** Content-Length；没给或看不懂时为 undefined */
function contentLength(response: FetchResponse): number | undefined {
  const value = response.headers.get('content-length');
  const length = value === null ? NaN : Number(value);
  return Number.isSafeInteger(length) && length >= 0 ? length : undefined;
}

/**
 * 按 Content-Length 写的大小，如「1.2 MB」；响应压缩过（Content-Encoding 不是 identity）时它是
 * 压缩后的大小，写成「2 KB（压缩后）」。没有 Content-Length 时为 undefined
 */
function declaredSize(response: FetchResponse): string | undefined {
  const length = contentLength(response);
  if (length === undefined) return undefined;
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase();
  const compressed = encoding !== undefined && encoding !== '' && encoding !== 'identity';
  return compressed ? `${formatSize(length)}（压缩后）` : formatSize(length);
}

/** 非文本内容：不读正文，只给一行说明 */
function other(response: FetchResponse, status: number): ReadResult {
  const size = declaredSize(response) ?? '大小未知';
  return {
    page: {
      url: response.url,
      method: '非文本内容',
      notes: [],
      summary: `[非文本内容：${response.mimeType ?? '类型未知'}，${size}]`,
    },
    status,
    truncated: false,
    jina: false,
  };
}

/**
 * HTML 转换；转出的东西太差时先渲染（有渲染器时），渲染出来的也不够好时交给 r.jina.ai；jina 也失败时用渲染出来的
 * （有内容的话），没有就用直接读取的（有的话），都带提示。
 * 她要求渲染（asked）时不看直接读取的够不够好，直接渲染：渲染出来的够好就用它；不够好、失败、不可用时，直接
 * 读取的够好就用直接读取的，提示渲染失败或不可用；直接读取的也不够好时照上面自动渲染的路走，只是用直接读取的那一步
 * 换成这句提示（不再叠「页面可能要 JavaScript 才能显示」）
 */
async function fromHtml(
  html: string,
  truncated: boolean,
  url: string,
  status: number,
  options: ReadOptions,
): Promise<ReadResult> {
  const converted = convert(html, url, options.mode);
  const local = ({ markdown, mode, hasComments, ...meta }: Converted, notes: string[]) => ({
    page: {
      url,
      ...meta,
      method: mode === 'article' ? '本地转换（正文）' : '本地转换（整页）',
      notes: [
        ...(truncated ? [truncatedNote] : []),
        ...(hasComments ? [commentsNote] : []),
        ...notes,
      ],
      content: markdown,
    },
    status,
    truncated,
    jina: false,
  });
  const good = converted !== undefined && isGood(converted);
  if (good && !options.asked) return local(converted, []);
  const rendered = await renderIfWanted(url, options);
  if (rendered?.kind === 'done' && rendered.converted && isGood(rendered.converted)) {
    return renderedResult(rendered, [], status);
  }
  // 她要求了渲染、却没用上渲染出来的：直接读取的那一份带上这句
  const askedNote = options.asked
    ? rendered?.kind === 'unavailable'
      ? renderUnavailableNote
      : renderFailedNote
    : undefined;
  // 直接读取的够好：渲染成功但仍然太差时另用一句（真的渲染失败、不可用时照上面那句）
  if (good) return local(converted, [rendered?.kind === 'done' ? stillPoorDirectNote : askedNote!]);
  return viaJina(
    url,
    status,
    rendered?.kind === 'done' && rendered.converted?.markdown
      ? () => renderedResult(rendered, [stillPoorNote], status)
      : converted?.markdown
        ? () => local(converted, [askedNote ?? javaScriptNote])
        : undefined,
    options,
    '抓取失败：页面内容取不到',
  );
}

/** 本地转换的结果够不够好：不太差（见 isPoorConversion） */
function isGood(converted: Converted): boolean {
  return !isPoorConversion(converted.markdown);
}

function isChallenge(url: string): boolean {
  return challengePages.some((matches) => matches(new URL(url)));
}

/** 渲染了一次：渲染出来的页面、它的网址（跳转后的）和照这次的 mode 转换的结果（转不出时没有） */
type Rendered = {
  kind: 'done';
  page: RenderedPage;
  url: string;
  converted?: Converted;
};

/**
 * 要渲染时渲染一次（ADR-0025）：有渲染器时（自动的、她要求的都是）；没有渲染器、她又要求了时是 unavailable；
 * 都不是时 undefined（不渲染，和没有这一步时一样）。失败时是 failed。日志的几项记进 trace。
 * 渲染器取回的网址不是 http、https 时（页面的脚本能改它）用请求的网址；它是验证页时报「网站要求验证，读不到」
 */
async function renderIfWanted(
  url: string,
  options: ReadOptions,
): Promise<Rendered | { kind: 'failed' | 'unavailable' } | undefined> {
  const { renderer, asked, signal, mode, trace } = options;
  if (!renderer) {
    if (!asked) return undefined;
    if (trace) Object.assign(trace, { render: 'asked', renderFailure: 'unavailable' });
    return { kind: 'unavailable' };
  }
  if (trace) trace.render = asked ? 'asked' : 'auto';
  // 工具剩下的时间不够渲染一次：不渲染，算超时
  const limit = stepBudget(options, Number.POSITIVE_INFINITY);
  if (limit === undefined) {
    if (trace) trace.renderFailure = 'timeout';
    return { kind: 'failed' };
  }
  const outcome = await renderer.render(url, signal, ...(Number.isFinite(limit) ? [limit] : []));
  if (trace) trace.renderMs = outcome.ms;
  if (!outcome.ok) {
    if (trace) trace.renderFailure = outcome.failure;
    return { kind: 'failed' };
  }
  const pageUrl = httpUrl(outcome.page.url) ?? url;
  if (isChallenge(pageUrl)) throw new ToolError('网站要求验证，读不到');
  const converted = convert(outcome.page.html, pageUrl, mode);
  return { kind: 'done', page: outcome.page, url: pageUrl, ...(converted ? { converted } : {}) };
}

/** 是 http、https 的网址时原样返回，否则 undefined */
function httpUrl(text: string): string | undefined {
  try {
    const { protocol } = new URL(text);
    return protocol === 'http:' || protocol === 'https:' ? text : undefined;
  } catch {
    return undefined;
  }
}

/** 渲染以后转换的结果：方法写「浏览器渲染（正文）」「浏览器渲染（整页）」，标题、作者、评论区照本地转换的规矩 */
function renderedResult(
  { page, url, converted }: Rendered,
  notes: string[],
  status: number,
): ReadResult {
  const { markdown, mode, hasComments, ...meta } = converted!;
  const title = meta.title || page.title;
  return {
    page: {
      url,
      ...meta,
      ...(title !== undefined ? { title } : {}),
      method: mode === 'article' ? '浏览器渲染（正文）' : '浏览器渲染（整页）',
      rendered: true,
      notes: [
        ...(page.truncated ? [truncatedNote] : []),
        ...(hasComments ? [commentsNote] : []),
        ...notes,
      ],
      content: markdown,
    },
    status,
    truncated: page.truncated,
    jina: false,
  };
}

function convert(html: string, url: string, mode: FetchMode): Converted | undefined {
  try {
    return convertHtml(html, url, mode);
  } catch {
    // 解析或转换出错：当作本地没有内容
    return undefined;
  }
}

/** 交给 r.jina.ai（退路关着时不交，当作它也没取到）；失败时用本地的结果，没有就以 failure 报错 */
async function viaJina(
  url: string,
  status: number,
  fallback: (() => ReadResult) | undefined,
  options: ReadOptions,
  failure: string,
): Promise<ReadResult> {
  const { requester, jina: jinaOptions, signal } = options;
  // 工具剩下的时间不够时不交（当作它也没取到）；够的话它的时限不超过剩下的时间
  const timeoutMs = jinaOptions ? stepBudget(options, jinaOptions.timeoutMs) : undefined;
  const jina =
    jinaOptions &&
    timeoutMs !== undefined &&
    (await readViaJina(requester, { ...jinaOptions, timeoutMs }, url, signal));
  if (jina) {
    return {
      page: {
        url,
        title: jina.title,
        method: '经 r.jina.ai',
        notes: jina.truncated ? [truncatedNote] : [],
        content: jina.content,
      },
      status,
      truncated: jina.truncated,
      jina: true,
    };
  }
  if (fallback) return fallback();
  throw new ToolError(failure);
}

/** Markdown 的标题：开头 front matter 的 title，没有就取第一个 `# ` 标题 */
function markdownTitle(text: string): string | undefined {
  const frontMatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  const title = frontMatter
    ?.match(/^title:[ \t]*(.*)$/m)?.[1]
    ?.trim()
    .replace(/^(["'])(.*)\1$/, '$2');
  return title || text.match(/^#[ \t]+(.+)$/m)?.[1]?.trim();
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const megabytes = bytes / 1024 / 1024;
  return megabytes < 1024
    ? `${Number(megabytes.toFixed(1))} MB`
    : `${Number((megabytes / 1024).toFixed(1))} GB`;
}
