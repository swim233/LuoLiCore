import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createRequester, FetchError, ToolError, type Requester } from '@luoli/plugin-api';
import { createFetchTool } from './index.js';
import type { RenderOutcome, Renderer } from './render.js';
import type { SiteHandler } from './sites.js';
import {
  caller,
  settingOptions,
  closeAll,
  ok,
  onClose,
  onlyLoopback,
  parseOutput as parse,
  router,
  serve,
  status,
  toolError,
  type Handler,
  type LogEntry,
} from './test-kit.js';

// 抓取网页的浏览器渲染（ADR-0025）：渲染器换成测试里的假渲染器（不起进程），网页和「r.jina.ai」各是一个本地服务

afterEach(closeAll);

const html = (body: string): Handler => ok(body, { 'content-type': 'text/html; charset=utf-8' });

const sentence = '这是渲染以后才出现的正文，讲的是一件很重要的事情。';
const directSentence = '这是直接读取就有的正文，静态的部分已经够长了。';

/** 渲染出来的文章页：标题、作者、正文 */
function renderedArticle(times = 15, title = '渲染的文章'): string {
  return `<html><head><title>${title}</title><meta name="author" content="李四"></head><body>
<nav>导航</nav><article><h1>${title}</h1><p>${sentence.repeat(times)}</p></article>
<footer>页脚的字</footer></body></html>`;
}

// 要脚本才能显示的页面（本地转出的太差）
const appShell =
  '<!doctype html><html><head><title>应用</title></head><body><div id="app"></div><p>加载中……</p></body></html>';
// 直接读取就够好的页面
const staticArticle = `<!doctype html><html><head><title>静态文章</title></head><body><article>
<h1>静态文章</h1><p>${directSentence.repeat(15)}</p></article></body></html>`;
// 渲染出来的仍然太差
const renderedPoor = '<html><head><title>仍然</title></head><body><p>仍在加载中</p></body></html>';

const jinaContent = `# 来自 jina 的正文\n\n${'jina 渲染出来的段落。'.repeat(30)}`;
const jinaOk: Handler = ok(`Title: 来自 jina 的标题\n\nMarkdown Content:\n${jinaContent}\n`, {
  'content-type': 'text/plain',
});

/** 假渲染器：记下收到的网址，按 respond 给结果 */
function fakeRenderer(respond: (url: string) => RenderOutcome | Promise<RenderOutcome>) {
  const calls: string[] = [];
  /** 每次调用时给的 limitMs */
  const limits: Array<number | undefined> = [];
  const renderer: Renderer = {
    render: async (url, signal, limitMs) => {
      calls.push(url);
      limits.push(limitMs);
      const outcome = await respond(url);
      if (signal.aborted) throw signal.reason;
      return outcome;
    },
  };
  return { renderer, calls, limits };
}

const rendersTo =
  (body: string, { url, truncated = false }: { url?: string; truncated?: boolean } = {}) =>
  (requested: string): RenderOutcome => ({
    ok: true,
    page: { url: url ?? requested, title: '文档的标题', html: body, truncated },
    ms: 1234,
  });
const fails =
  (failure: 'timeout' | 'error' | 'output' | 'unavailable' = 'error') =>
  (): RenderOutcome => ({ ok: false, failure, ms: 25_000 });

async function fixture(
  routes: Record<string, Handler>,
  {
    jina = status(500),
    renderer,
    settings,
    sites,
    now,
  }: {
    jina?: Handler;
    renderer?: Renderer;
    settings?: Record<string, boolean | number>;
    sites?: SiteHandler[];
    /** 量剩下的时间用的时钟（工具的时间限制照默认的 60 秒） */
    now?: () => number;
  } = {},
) {
  const web = await serve(router(routes));
  const reader = await serve(jina);
  const base = createRequester({ isBlocked: onlyLoopback });
  onClose(() => base.close());
  /** 每次请求「r.jina.ai」时给的时限 */
  const jinaTimeouts: Array<number | undefined> = [];
  const requester: Requester = {
    get: (target, options) => {
      if (String(target).startsWith(reader.origin)) jinaTimeouts.push(options?.timeoutMs);
      return base.get(target, options);
    },
    post: (target, options) => base.post(target, options),
    close: () => base.close(),
  };
  const tool = createFetchTool({
    requester,
    jinaReader: `${reader.origin}/`,
    ...(renderer ? { renderer: () => renderer } : {}),
    ...(sites ? { sites } : {}),
    ...(now ? { now } : {}),
    ...settingOptions(settings),
  });
  const logs: LogEntry[] = [];
  const call = caller(tool, logs);
  return {
    web,
    reader,
    call,
    logs,
    jinaTimeouts,
    url: (path: string) => `${web.origin}${path}`,
  };
}

const done = (logs: LogEntry[]) => logs.find((log) => log.msg === 'fetch.done')!.fields;

// 只看工具的定义（名字、时限、说明、参数），不执行：请求器用不上
const unusedRequester = createRequester();
afterAll(() => unusedRequester.close());
const fetchTool = createFetchTool({ requester: unusedRequester, ...settingOptions() });

describe('工具定义（ADR-0025 的原文）', () => {
  it('工具说明的第二段、第四段，参数 render 的说明', () => {
    const paragraphs = fetchTool.description.split('\n');
    expect(paragraphs[1]).toBe(
      '结果开头几行为元数据（URL、标题、长度等），`---` 之后是正文。正文太长时一次只给一段，头部「长度」一行给出接着读用的参数；offset 按同一个 mode 和 render 计，更换其中任何一个时从 0 读起。',
    );
    expect(paragraphs[3]).toBe(
      '部分网页须执行 JavaScript 才显示内容，工具认出时会自动在浏览器中渲染后再读取。结果中只有导航、「加载中」等，没有正文时，可以填写 render: true 再次调用。',
    );
    expect(paragraphs).toHaveLength(4);
    const schema = fetchTool.input.toJSONSchema() as {
      properties: Record<string, { description?: string; type?: string; default?: unknown }>;
    };
    expect(Object.keys(schema.properties)).toEqual(['url', 'offset', 'mode', 'render']);
    expect(schema.properties.render).toEqual({
      type: 'boolean',
      default: false,
      description:
        '是否在浏览器中执行网页的 JavaScript 后再读取，默认为 false。较慢，仅在上次的结果中没有正文时填写 true',
    });
  });
});

describe('自动渲染：本地转出的太差', () => {
  it('渲染出来的够好：用它，方法写「浏览器渲染（正文）」，标题、作者照本地转换的规矩，不交给 jina；日志记 auto 和用时', async () => {
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url, reader, logs } = await fixture(
      { '/app': html(appShell) },
      { renderer, jina: jinaOk },
    );
    const { fields, body } = parse(await call({ url: url('/app') }));
    expect(fields).toMatchObject({
      URL: url('/app'),
      标题: '渲染的文章',
      作者: '李四',
      方法: '浏览器渲染（正文）',
    });
    expect(fields.提示).toBeUndefined();
    expect(body).toContain(sentence);
    expect(body).not.toContain('导航');
    expect(body).not.toContain('页脚的字');
    expect(calls).toEqual([url('/app')]);
    expect(reader.requests).toHaveLength(0);
    expect(done(logs)).toMatchObject({
      method: '浏览器渲染（正文）',
      render: 'auto',
      renderMs: 1234,
      jina: false,
    });
    expect(done(logs).renderFailure).toBeUndefined();
  });

  it('mode: "page" 时方法写「浏览器渲染（整页）」，正文以外的也在', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url } = await fixture({ '/app': html(appShell) }, { renderer });
    const { fields, body } = parse(await call({ url: url('/app'), mode: 'page' }));
    expect(fields.方法).toBe('浏览器渲染（整页）');
    expect(body).toContain('页脚的字');
  });

  it('渲染的是跳转以后的网址；结果的 URL 是渲染器取回的网址', async () => {
    const { renderer, calls } = fakeRenderer(
      rendersTo(renderedArticle(), { url: 'https://example.com/after-js' }),
    );
    const { call, url } = await fixture(
      { '/old': status(302, { location: '/app' }), '/app': html(appShell) },
      { renderer },
    );
    const { fields } = parse(await call({ url: url('/old') }));
    expect(calls).toEqual([url('/app')]);
    expect(fields.URL).toBe('https://example.com/after-js');
  });

  it('渲染器取回的网址不是 http、https 时，结果的 URL 用请求的网址', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedArticle(), { url: 'about:blank' }));
    const { call, url } = await fixture({ '/app': html(appShell) }, { renderer });
    expect(parse(await call({ url: url('/app') })).fields.URL).toBe(url('/app'));
  });

  it('渲染以后到了验证页：「网站要求验证，读不到」', async () => {
    const { renderer } = fakeRenderer(
      rendersTo(renderedArticle(), { url: 'https://mp.example.com/mp/wappoc_appmsgcaptcha?x=1' }),
    );
    const { call, url, reader, logs } = await fixture(
      { '/app': html(appShell) },
      { renderer, jina: jinaOk },
    );
    expect(await toolError(call({ url: url('/app') }))).toBe('网站要求验证，读不到');
    expect(reader.requests).toHaveLength(0);
    expect(logs.find((log) => log.msg === 'fetch.failed')!.fields).toMatchObject({
      reason: '网站要求验证，读不到',
      render: 'auto',
      renderMs: 1234,
    });
  });

  it('渲染出来的被截短：提示正文超过 5 MB', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedArticle(), { truncated: true }));
    const { call, url, logs } = await fixture({ '/app': html(appShell) }, { renderer });
    expect(parse(await call({ url: url('/app') })).fields.提示).toBe(
      '正文超过 5 MB，后面的部分没有读',
    );
    expect(done(logs).truncated).toBe(true);
  });

  it('渲染出来的仍然太差：交给 jina，jina 成功时用 jina 的', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedPoor));
    const { call, url, reader } = await fixture(
      { '/app': html(appShell) },
      { renderer, jina: jinaOk },
    );
    const { fields, body } = parse(await call({ url: url('/app') }));
    expect(fields.方法).toBe('经 r.jina.ai');
    expect(body).toBe(jinaContent);
    expect(reader.requests).toHaveLength(1);
  });

  it('渲染出来的仍然太差、jina 也失败：用渲染出来的，提示「浏览器渲染后仍未读到正文」', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedPoor));
    const { call, url } = await fixture({ '/app': html(appShell) }, { renderer });
    const { fields, body } = parse(await call({ url: url('/app') }));
    expect(fields.方法).toBe('浏览器渲染（整页）');
    expect(fields.提示).toBe('浏览器渲染后仍未读到正文');
    expect(body).toContain('仍在加载中');
  });

  it('渲染出来的仍然太差、jina 的退路关着：同样用渲染出来的，不请求 jina', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedPoor));
    const { call, url, reader } = await fixture(
      { '/app': html(appShell) },
      { renderer, jina: jinaOk, settings: { FETCH_JINA: false } },
    );
    expect(parse(await call({ url: url('/app') })).fields.提示).toBe('浏览器渲染后仍未读到正文');
    expect(reader.requests).toHaveLength(0);
  });

  it('渲染失败：交给 jina；jina 也失败时用直接读取的，提示照旧是「页面可能要 JavaScript 才能显示」；日志记失败的类别', async () => {
    const { renderer } = fakeRenderer(fails('timeout'));
    const withJina = await fixture({ '/app': html(appShell) }, { renderer, jina: jinaOk });
    expect(parse(await withJina.call({ url: withJina.url('/app') })).fields.方法).toBe(
      '经 r.jina.ai',
    );

    const { call, url, logs } = await fixture({ '/app': html(appShell) }, { renderer });
    const { fields, body } = parse(await call({ url: url('/app') }));
    expect(fields.方法).toBe('本地转换（整页）');
    expect(fields.提示).toBe('页面可能要 JavaScript 才能显示');
    expect(body).toContain('加载中');
    expect(done(logs)).toMatchObject({
      render: 'auto',
      renderMs: 25_000,
      renderFailure: 'timeout',
    });
  });

  it('渲染出来、直接读取的都没有内容，jina 也失败：报「抓取失败：页面内容取不到」，日志带渲染的几项', async () => {
    const empty = '<html><body><div id="app"></div></body></html>';
    const { renderer } = fakeRenderer(rendersTo(empty));
    const { call, url, logs } = await fixture({ '/blank': html(empty) }, { renderer });
    expect(await toolError(call({ url: url('/blank') }))).toBe('抓取失败：页面内容取不到');
    expect(logs.find((log) => log.msg === 'fetch.failed')!.fields).toEqual({
      mode: 'article',
      reason: '抓取失败：页面内容取不到',
      render: 'auto',
      renderMs: 1234,
    });
  });

  it('直接读取的够好：不渲染', async () => {
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url, logs } = await fixture({ '/a': html(staticArticle) }, { renderer });
    expect(parse(await call({ url: url('/a') })).fields.方法).toBe('本地转换（正文）');
    expect(calls).toEqual([]);
    expect(done(logs).render).toBeUndefined();
  });

  it('Markdown、纯文本、JSON、图片以外的类型不渲染', async () => {
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url } = await fixture(
      {
        '/short.md': ok('# 短', { 'content-type': 'text/markdown' }),
        '/short.txt': ok('短', { 'content-type': 'text/plain' }),
        '/short.json': ok('{}', { 'content-type': 'application/json' }),
        '/doc.pdf': ok('%PDF-1.4', { 'content-type': 'application/pdf' }),
      },
      { renderer },
    );
    for (const path of ['/short.md', '/short.txt', '/short.json', '/doc.pdf']) {
      await call({ url: url(path) });
    }
    expect(calls).toEqual([]);
  });
});

describe('自动渲染：三个 User-Agent 都被拒', () => {
  it('渲染出来的够好：用它', async () => {
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url, reader, web } = await fixture(
      { '/blocked': status(403) },
      { renderer, jina: jinaOk },
    );
    const { fields, body } = parse(await call({ url: url('/blocked') }));
    expect(fields.方法).toBe('浏览器渲染（正文）');
    expect(body).toContain(sentence);
    expect(web.requests).toHaveLength(3);
    expect(calls).toEqual([url('/blocked')]);
    expect(reader.requests).toHaveLength(0);
  });

  it('渲染出来的仍然太差、jina 也失败：用渲染出来的，提示「浏览器渲染后仍未读到正文」', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedPoor));
    const { call, url } = await fixture({ '/blocked': status(403) }, { renderer });
    const { fields } = parse(await call({ url: url('/blocked') }));
    expect(fields.提示).toBe('浏览器渲染后仍未读到正文');
  });

  it('渲染失败、jina 也失败：两种说法照旧', async () => {
    const { renderer } = fakeRenderer(fails());
    const on = await fixture({ '/blocked': status(403) }, { renderer });
    expect(await toolError(on.call({ url: on.url('/blocked') }))).toBe(
      '抓取失败：HTTP 403（r.jina.ai 也没取到）',
    );
    const off = await fixture(
      { '/blocked': status(403) },
      { renderer, settings: { FETCH_JINA: false } },
    );
    expect(await toolError(off.call({ url: off.url('/blocked') }))).toBe('抓取失败：HTTP 403');
  });

  it('渲染失败、jina 成功：用 jina 的', async () => {
    const { renderer } = fakeRenderer(fails());
    const { call, url } = await fixture({ '/blocked': status(403) }, { renderer, jina: jinaOk });
    expect(parse(await call({ url: url('/blocked') })).fields.方法).toBe('经 r.jina.ai');
  });
});

describe('「长度」一行', () => {
  it('渲染过的页面接着读时带上 render=true', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedArticle(1200)));
    const { call, url } = await fixture({ '/app': html(appShell) }, { renderer });
    const first = parse(await call({ url: url('/app') }));
    expect(first.fields.长度).toMatch(
      /^正文共 \d+ 字符，这次是第 0–20000 字符；要接着读，用 offset=20000、render=true$/,
    );
    // 照「长度」给的参数接着读，和不填 render 自动渲染的是同一份正文
    const asked = parse(await call({ url: url('/app'), offset: 20_000, render: true }));
    const auto = parse(await call({ url: url('/app'), offset: 20_000 }));
    expect(asked.fields.长度).toMatch(/^正文共 \d+ 字符，这次是第 20000–\d+ 字符/);
    expect(asked.body).toBe(auto.body);
    expect(asked.body!.length).toBeGreaterThan(0);
  });

  it('没渲染过的照旧', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedArticle()));
    const long = 'a'.repeat(30_000);
    const { call, url } = await fixture(
      { '/long': ok(long, { 'content-type': 'text/plain' }) },
      { renderer },
    );
    expect(parse(await call({ url: url('/long') })).fields.长度).toBe(
      '正文共 30000 字符，这次是第 0–20000 字符；要接着读，用 offset=20000',
    );
  });
});

describe('她填了 render: true', () => {
  it('HTML：直接读取的够好也渲染，用渲染出来的；日志记 asked', async () => {
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url, logs } = await fixture({ '/a': html(staticArticle) }, { renderer });
    const { fields, body } = parse(await call({ url: url('/a'), render: true }));
    expect(fields.方法).toBe('浏览器渲染（正文）');
    expect(body).toContain(sentence);
    expect(calls).toEqual([url('/a')]);
    expect(done(logs)).toMatchObject({ render: 'asked', renderMs: 1234 });
  });

  it('不是 HTML 的（Markdown、纯文本、JSON）：不渲染，不加提示，结果和不填时相同', async () => {
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url } = await fixture(
      {
        '/a.md': ok('# 标题\n\n正文', { 'content-type': 'text/markdown' }),
        '/a.txt': ok('纯文本', { 'content-type': 'text/plain' }),
        '/a.json': ok('{"a":1}', { 'content-type': 'application/json' }),
      },
      { renderer },
    );
    for (const path of ['/a.md', '/a.txt', '/a.json']) {
      expect(await call({ url: url(path), render: true })).toBe(await call({ url: url(path) }));
    }
    expect(calls).toEqual([]);
  });

  it('渲染失败：用直接读取的，提示「浏览器渲染失败，以下是直接读取的内容」，不交给 jina', async () => {
    const { renderer } = fakeRenderer(fails('error'));
    const { call, url, reader, logs } = await fixture(
      { '/a': html(staticArticle) },
      { renderer, jina: jinaOk },
    );
    const { fields, body } = parse(await call({ url: url('/a'), render: true }));
    expect(fields.方法).toBe('本地转换（正文）');
    expect(fields.提示).toBe('浏览器渲染失败，以下是直接读取的内容');
    expect(body).toContain(directSentence);
    expect(reader.requests).toHaveLength(0);
    expect(done(logs)).toMatchObject({ render: 'asked', renderFailure: 'error' });
  });

  it('渲染出来的不如直接读取的（太差）：用直接读取的，提示「浏览器渲染后仍未读到正文，以下是直接读取的内容」，不交给 jina', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedPoor));
    const { call, url, reader } = await fixture(
      { '/a': html(staticArticle) },
      { renderer, jina: jinaOk },
    );
    const { fields } = parse(await call({ url: url('/a'), render: true }));
    expect(fields.方法).toBe('本地转换（正文）');
    expect(fields.提示).toBe('浏览器渲染后仍未读到正文，以下是直接读取的内容');
    expect(reader.requests).toHaveLength(0);
  });

  it.each([
    ['开关关着', { FETCH_RENDER: false }, true],
    ['启动时没找到程序', undefined, false],
  ])(
    '渲染不可用（%s）：用直接读取的，提示「浏览器渲染不可用，以下是直接读取的内容」；日志记 asked、unavailable',
    async (_name, settings, withRenderer) => {
      const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
      const { call, url, logs } = await fixture(
        { '/a': html(staticArticle) },
        { ...(withRenderer ? { renderer } : {}), ...(settings ? { settings } : {}) },
      );
      const { fields } = parse(await call({ url: url('/a'), render: true }));
      expect(fields.方法).toBe('本地转换（正文）');
      expect(fields.提示).toBe('浏览器渲染不可用，以下是直接读取的内容');
      expect(calls).toEqual([]);
      expect(done(logs)).toMatchObject({ render: 'asked', renderFailure: 'unavailable' });
      expect(done(logs).renderMs).toBeUndefined();
    },
  );

  it('直接读取的也太差、渲染失败、jina 也失败：用直接读取的，只有渲染失败那一句提示', async () => {
    const { renderer } = fakeRenderer(fails());
    const { call, url, reader } = await fixture({ '/app': html(appShell) }, { renderer });
    const { fields } = parse(await call({ url: url('/app'), render: true }));
    expect(fields.提示).toBe('浏览器渲染失败，以下是直接读取的内容');
    expect(reader.requests).toHaveLength(1);
  });

  it('直接读取的也太差、渲染不可用、jina 也失败：只有不可用那一句提示', async () => {
    const { call, url } = await fixture({ '/app': html(appShell) });
    const { fields } = parse(await call({ url: url('/app'), render: true }));
    expect(fields.提示).toBe('浏览器渲染不可用，以下是直接读取的内容');
  });

  it('直接读取的也太差、渲染出来的仍然太差：交给 jina，jina 也失败时用渲染出来的，提示「浏览器渲染后仍未读到正文」', async () => {
    const { renderer } = fakeRenderer(rendersTo(renderedPoor));
    const poor = await fixture({ '/app': html(appShell) }, { renderer });
    const { fields } = parse(await poor.call({ url: poor.url('/app'), render: true }));
    expect(fields.提示).toBe('浏览器渲染后仍未读到正文');
    expect(poor.reader.requests).toHaveLength(1);

    const withJina = await fixture({ '/app': html(appShell) }, { renderer, jina: jinaOk });
    expect(
      parse(await withJina.call({ url: withJina.url('/app'), render: true })).fields.方法,
    ).toBe('经 r.jina.ai');
  });

  it('不走站点处理器，直接进通用流程', async () => {
    const seen: string[] = [];
    const handler: SiteHandler = {
      name: 'test',
      matches: () => true,
      read: async (url) => {
        seen.push(url.href);
        return { url: url.href, method: '测试接口', notes: [], content: '处理器给的内容' };
      },
    };
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url } = await fixture(
      { '/a': html(staticArticle) },
      { renderer, sites: [handler] },
    );
    expect(parse(await call({ url: url('/a') })).fields.方法).toBe('测试接口');
    expect(parse(await call({ url: url('/a'), render: true })).fields.方法).toBe(
      '浏览器渲染（正文）',
    );
    expect(seen).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('状态码出错照旧报错，不渲染', async () => {
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url } = await fixture({ '/x': status(404) }, { renderer });
    expect(await toolError(call({ url: url('/x'), render: true }))).toBe('抓取失败：HTTP 404');
    expect(calls).toEqual([]);
  });
});

describe('开关关着、渲染器不可用时和没有这一步时逐字节相同', () => {
  const routes = () => ({
    '/app': html(appShell),
    '/a': html(staticArticle),
    '/blocked': status(403),
    '/long': ok('a'.repeat(30_000), { 'content-type': 'text/plain' }),
    '/blank': html('<html><body><div id="app"></div></body></html>'),
  });

  it.each([
    ['开关关着', { FETCH_RENDER: false }, {}],
    ['开关关着、jina 也关着', { FETCH_RENDER: false, FETCH_JINA: false }, { FETCH_JINA: false }],
  ])('%s：不调渲染器，结果和日志都和没有渲染器时相同', async (_name, settings, plainSettings) => {
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    for (const jina of [jinaOk, status(500)]) {
      const plain = await fixture(routes(), { jina, settings: plainSettings });
      const off = await fixture(routes(), { jina, renderer, settings });
      for (const path of ['/app', '/a', '/blocked', '/long', '/blank']) {
        const result = (fixtureCall: typeof plain) =>
          fixtureCall.call({ url: fixtureCall.url(path) }).then(
            (output) => output.replaceAll(fixtureCall.web.origin, 'ORIGIN'),
            (error: unknown) => (error instanceof ToolError ? `错误：${error.message}` : error),
          );
        expect(await result(off)).toBe(await result(plain));
      }
      expect(off.logs).toEqual(plain.logs);
    }
    expect(calls).toEqual([]);
  });
});

describe('工具剩下的时间（工具的时间限制默认 60 秒）', () => {
  // 时钟是假的：只在测试让它走时才走，算出来的剩余时间和机器忙不忙无关
  function fakeClock() {
    let at = 1_000_000;
    return {
      now: () => at,
      advance: (ms: number) => {
        at += ms;
      },
    };
  }
  /** 直接请求时用掉 ms（时钟往前走），然后照常给出静态的壳 */
  const slowShell =
    (clock: ReturnType<typeof fakeClock>, ms: number): Handler =>
    (request, response) => {
      clock.advance(ms);
      html(appShell)(request, response);
    };

  it('剩下的时间够：渲染器拿到的上限是剩下的时间减 2 秒；交给 r.jina.ai 时照它自己的时限', async () => {
    const clock = fakeClock();
    const { renderer, limits } = fakeRenderer(rendersTo(renderedPoor));
    const { call, url, reader, jinaTimeouts } = await fixture(
      { '/app': html(appShell) },
      { renderer, jina: jinaOk, now: clock.now },
    );
    expect(parse(await call({ url: url('/app') })).fields.方法).toBe('经 r.jina.ai');
    expect(limits).toEqual([58_000]);
    expect(reader.requests).toHaveLength(1);
    expect(jinaTimeouts).toEqual([20_000]);
  });

  it('剩下的比 r.jina.ai 自己的时限短：它的时限缩成剩下的时间减 2 秒', async () => {
    // 没有渲染器，直接请求用掉 45 秒：剩下 15 秒，减去 2 秒是 13 秒（它自己的是 20 秒）
    const clock = fakeClock();
    const { call, url, reader, jinaTimeouts } = await fixture(
      { '/app': slowShell(clock, 45_000) },
      { jina: jinaOk, now: clock.now },
    );
    expect(parse(await call({ url: url('/app') })).fields.方法).toBe('经 r.jina.ai');
    expect(reader.requests).toHaveLength(1);
    expect(jinaTimeouts).toEqual([13_000]);
  });

  it('渲染以后剩下的不够（减去 2 秒不到 5 秒）：不交给 r.jina.ai，照它也没取到处理', async () => {
    // 渲染用掉 57 秒：剩下 3 秒，减去 2 秒是 1 秒
    const clock = fakeClock();
    const { renderer, limits } = fakeRenderer((requested) => {
      clock.advance(57_000);
      return rendersTo(renderedPoor)(requested);
    });
    const { call, url, reader } = await fixture(
      { '/app': html(appShell) },
      { renderer, jina: jinaOk, now: clock.now },
    );
    const { fields } = parse(await call({ url: url('/app') }));
    expect(limits).toEqual([58_000]);
    expect(fields.提示).toBe('浏览器渲染后仍未读到正文');
    expect(reader.requests).toHaveLength(0);
  });

  it('直接请求以后剩下的不够渲染一次：不渲染，日志记超时；也不交给 r.jina.ai', async () => {
    // 直接请求用掉 57 秒：剩下 3 秒，减去 2 秒是 1 秒
    const clock = fakeClock();
    const { renderer, calls } = fakeRenderer(rendersTo(renderedArticle()));
    const { call, url, reader, logs } = await fixture(
      { '/app': slowShell(clock, 57_000) },
      { renderer, jina: jinaOk, now: clock.now },
    );
    const { fields } = parse(await call({ url: url('/app') }));
    expect(fields.提示).toBe('页面可能要 JavaScript 才能显示');
    expect(calls).toEqual([]);
    expect(reader.requests).toHaveLength(0);
    expect(done(logs)).toMatchObject({ render: 'auto', renderFailure: 'timeout' });
    expect(done(logs).renderMs).toBeUndefined();
  });
});

describe('中止', () => {
  it('渲染期间中止：以中止结束，不是 ToolError', async () => {
    // 真的渲染器被中止时抛 FetchError（aborted），见 render.test.ts
    const renderer: Renderer = {
      render: (_url, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new FetchError('aborted', '请求已中止', { cause: signal.reason })),
            { once: true },
          );
        }),
    };
    const { call, url, logs } = await fixture({ '/app': html(appShell) }, { renderer });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const error = await call({ url: url('/app') }, { signal: controller.signal }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(error).not.toBeInstanceOf(ToolError);
    expect(error).toMatchObject({ kind: 'aborted' });
    expect(logs).toEqual([]);
  });
});
