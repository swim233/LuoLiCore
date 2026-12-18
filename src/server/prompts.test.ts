import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { parseServerConfig } from './config.js';
import { testService } from './test-kit.js';
import type { PromptItem, PromptSaveError, PromptsResponse } from './types.js';

// 提示词的接口（ADR-0016）：读、存、恢复；内置的存进覆盖目录，设了 LUOLI_PROMPT 的人设写回那个文件；
// 存了以后下一次回复就用新的。提示词都是测试自己写的假内容，不拿仓库里的文字做断言

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

/** 假的内置提示词：变量都照清单写对 */
const builtin: Record<string, string> = {
  'system.md': '默认的假人设',
  'message-format.md': '假的消息格式说明',
  'reply-format-markdown-math.md': '假的排版说明：Markdown 与公式',
  'reply-format-markdown.md': '假的排版说明：Markdown',
  'reply-format-plain.md': '假的排版说明：纯文字',
  'conversation.md': '假的当前会话：{{title}}',
  'prior-summary.md': '假的之前的摘要：{{summary}}',
  'cleared.md': '假的清空于 {{time}}',
  'summary.md': '假的摘要指令：{{scope}}，{{maxChars}} 字以内',
  'summary-memory.md': '假的摘要的记忆那一句',
  'summary-scope-idle.md': '假的空闲范围',
  'summary-scope-before.md': '假的范围：{{time}} 之前',
  'summary-scope-recent.md': '假的范围：保留 {{keep}} 条',
  'tool-limit.md': '假的收尾提示',
  'memory.md': '假的记忆，{{count}} 条：\n{{memories}}',
  'memory-off.md': '假的记忆已关闭',
  'memory-curate.md': '假的整理记忆：{{scope}}',
  'memory-digest.md': '假的往事：{{digest}}',
  'memory-merge.md': '假的合并记忆：今天 {{today}}，早于 {{cutoff}}',
  'memory-merge-input.md': '假的合并请求里的记忆：{{digest}}\n{{memories}}',
  'image-caption.md': '假的描述图片',
  'sticker-caption.md': '假的描述贴纸',
  'sticker-emoji.md': '假的贴纸 emoji：{{emoji}}',
  'image-caption-note.md': '假的图片描述的说明',
  'reply-caption-note.md': '假的被回复的图片的说明',
};

const ids = [
  'persona',
  'message-format',
  'image-caption-note',
  'reply-caption-note',
  'reply-format-markdown-math',
  'reply-format-markdown',
  'reply-format-plain',
  'conversation',
  'prior-summary',
  'cleared',
  'summary',
  'summary-memory',
  'summary-scope-idle',
  'summary-scope-before',
  'summary-scope-recent',
  'tool-limit',
  'memory',
  'memory-digest',
  'memory-off',
  'memory-curate',
  'memory-merge',
  'memory-merge-input',
  'image-caption',
  'sticker-caption',
  'sticker-emoji',
];

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isRoot = process.getuid?.() === 0;

async function waitUntil(check: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await sleep(5);
  }
}

/** 每次回答「好」，记下收到的 system */
function recordingModel() {
  const systems: string[] = [];
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const first = prompt[0];
      systems.push(first?.role === 'system' ? first.content : '');
      const chunks: StreamPart[] = [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: '好' },
        { type: 'text-end', id: 't' },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
        },
      ];
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  return { model, systems };
}

/**
 * 装一套：临时目录里的假内置提示词（builtin/）、覆盖目录（data/prompts/，还不存在）；persona 时 LUOLI_PROMPT
 * 指向临时目录里的一份假人设（权限 0640；link 时指向它的是一个符号链接）。连着一个 SSE 的面板
 */
async function setup({ persona }: { persona?: 'file' | 'link' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'luoli-prompts-'));
  cleanups.push(() => {
    chmodSync(root, 0o700);
    for (const dir of ['builtin', 'data', 'data/prompts', 'real']) {
      if (existsSync(join(root, dir))) chmodSync(join(root, dir), 0o700);
    }
    rmSync(root, { recursive: true, force: true });
  });
  const dir = join(root, 'builtin');
  mkdirSync(dir);
  for (const [file, text] of Object.entries(builtin)) writeFileSync(join(dir, file), `${text}\n`);
  mkdirSync(join(root, 'data'));
  const overrideDir = join(root, 'data', 'prompts');
  let personaPath: string | undefined;
  let realPersona: string | undefined;
  if (persona) {
    mkdirSync(join(root, 'real'));
    realPersona = join(root, 'real', 'persona.md');
    writeFileSync(realPersona, '\n指定的假人设\n');
    chmodSync(realPersona, 0o640);
    personaPath = realPersona;
    if (persona === 'link') {
      personaPath = join(root, 'link.md');
      symlinkSync(realPersona, personaPath);
    }
  }
  const { model, systems } = recordingModel();
  const service = await testService({ model, prompts: { dir, overrideDir, personaPath } });
  const events = await panel(service.request);

  const json = (method: string, path: string, body: unknown) =>
    service.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const list = async () =>
    ((await (await service.request('/api/prompts')).json()) as PromptsResponse).prompts;
  const itemOf = async (id: string) => (await list()).find((item) => item.id === id)!;
  const save = async (id: string, text: unknown) => {
    const response = await json('PUT', `/api/prompts/${id}`, { text });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const restore = async (id: string) => {
    const response = await json('POST', `/api/prompts/${id}/restore`, {});
    return { status: response.status, body: (await response.json()) as unknown };
  };
  /** 发一条网页消息，把回复读完；返回这次请求的 system */
  const send = async (text: string) => {
    const before = systems.length;
    const response = await json('POST', '/api/chat', { text });
    await response.text();
    expect(systems.length).toBe(before + 1);
    return systems.at(-1)!;
  };
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  return {
    service,
    systems,
    json,
    root,
    dir,
    overrideDir,
    personaPath,
    realPersona,
    events,
    list,
    itemOf,
    save,
    restore,
    send,
    logs,
  };
}

/** 连上 SSE，在后台一直读，收到的事件按顺序记下 */
async function panel(request: (path: string) => Response | Promise<Response>) {
  const response = await request('/api/events');
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel().catch(() => {}));
  const decoder = new TextDecoder();
  const received: Array<{ event: string; data: unknown }> = [];
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
          const lines = buffer.slice(0, at).split('\n');
          buffer = buffer.slice(at + 2);
          const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
          const data = lines
            .filter((line) => line.startsWith('data: '))
            .map((line) => line.slice(6))
            .join('\n');
          if (event) received.push({ event, data: JSON.parse(data) });
        }
      }
    } catch {
      // 测试结束时取消
    }
  })();
  await waitUntil(() => received.length > 0);
  return { received, of: (event: string) => received.filter((item) => item.event === event) };
}

describe('GET /api/prompts', () => {
  it('没设人设路径：二十五项，人设在最前，三个排版说明紧跟消息格式说明，摘要的记忆那一句紧跟摘要指令，记忆的六个（往事那一行紧跟记忆那一块，合并的两个在整理之后）之后是图片的描述的三个，再是消息格式说明里图片描述的两句；内置的写 prompts/文件名，变量照清单，都没改过、都能恢复', async () => {
    const { list } = await setup();

    const prompts = await list();

    expect(prompts.map((item) => item.id)).toEqual(ids);
    expect(prompts[0]).toEqual({
      id: 'persona',
      file: 'prompts/system.md',
      text: '默认的假人设',
      variables: { required: [], optional: [] },
      modified: false,
      restorable: true,
    } satisfies PromptItem);
    expect(prompts.find((item) => item.id === 'summary')).toEqual({
      id: 'summary',
      file: 'prompts/summary.md',
      text: '假的摘要指令：{{scope}}，{{maxChars}} 字以内',
      variables: { required: ['scope'], optional: ['maxChars', 'memoryNote'] },
      modified: false,
      restorable: true,
    } satisfies PromptItem);
    expect(prompts.find((item) => item.id === 'reply-format-plain')).toEqual({
      id: 'reply-format-plain',
      file: 'prompts/reply-format-plain.md',
      text: '假的排版说明：纯文字',
      variables: { required: [], optional: [] },
      modified: false,
      restorable: true,
    } satisfies PromptItem);
    expect(prompts.find((item) => item.id === 'memory')).toEqual({
      id: 'memory',
      file: 'prompts/memory.md',
      text: '假的记忆，{{count}} 条：\n{{memories}}',
      variables: { required: ['memories'], optional: ['count', 'digest'] },
      modified: false,
      restorable: true,
    } satisfies PromptItem);
    expect(prompts.find((item) => item.id === 'memory-merge')).toEqual({
      id: 'memory-merge',
      file: 'prompts/memory-merge.md',
      text: '假的合并记忆：今天 {{today}}，早于 {{cutoff}}',
      variables: { required: ['today', 'cutoff'], optional: [] },
      modified: false,
      restorable: true,
    } satisfies PromptItem);
    expect(prompts.find((item) => item.id === 'memory-off')).toEqual({
      id: 'memory-off',
      file: 'prompts/memory-off.md',
      text: '假的记忆已关闭',
      variables: { required: [], optional: [] },
      modified: false,
      restorable: true,
    } satisfies PromptItem);
    expect(prompts.every((item) => !item.modified && item.restorable)).toBe(true);
  });

  it('设了人设路径：人设写绝对路径、是那个文件的内容、不能恢复', async () => {
    const { list, personaPath } = await setup({ persona: 'file' });

    const [persona] = await list();

    expect(persona).toEqual({
      id: 'persona',
      file: personaPath!,
      text: '指定的假人设',
      variables: { required: [], optional: [] },
      modified: false,
      restorable: false,
    } satisfies PromptItem);
  });

  it('某一个读不了：500，写明是哪个文件、什么原因，不带内容', async () => {
    const { service, overrideDir } = await setup();
    mkdirSync(join(overrideDir, 'tool-limit.md'), { recursive: true });

    const response = await service.request('/api/prompts');

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: `提示词读取失败：${join(overrideDir, 'tool-limit.md')}（读不了（EISDIR））`,
    });
  });
});

describe('保存内置的提示词', () => {
  it('写进覆盖目录（0600）、仓库里的不动；GET 变了、modified；推 prompts 事件；日志只有 id；下一次回复用新的', async () => {
    const { save, itemOf, overrideDir, dir, events, logs, send } = await setup();
    const before = await send('一');
    expect(before).toContain('假的消息格式说明');

    const { status, body } = await save('message-format', '\n  改过的格式说明 {{不是变量}}?\n');

    expect(status).toBe(400);
    expect((body as PromptSaveError).problems).toMatchObject([{ code: 'unknown' }]);

    const saved = await save('message-format', '\n  改过的格式说明\n\n');
    expect(saved.status).toBe(200);
    const item = saved.body as PromptItem;
    expect(item).toEqual({
      id: 'message-format',
      file: 'prompts/message-format.md',
      text: '改过的格式说明',
      variables: { required: [], optional: ['imageCaptionNote', 'replyCaptionNote'] },
      modified: true,
      restorable: true,
    } satisfies PromptItem);
    const path = join(overrideDir, 'message-format.md');
    expect(readFileSync(path, 'utf8')).toBe('改过的格式说明\n');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, 'message-format.md'), 'utf8')).toBe('假的消息格式说明\n');
    expect(await itemOf('message-format')).toEqual(item);

    await waitUntil(() => events.of('prompts').length === 1);
    expect(events.of('prompts')[0]!.data).toEqual(item);
    expect(logs('prompts.saved').map((entry) => entry.fields)).toEqual([{ id: 'message-format' }]);

    const after = await send('二');
    expect(after).toContain('改过的格式说明');
    expect(after).not.toContain('假的消息格式说明');
  });

  it('没设人设路径时的人设和内置的一样：存进覆盖目录的 system.md，下一次回复的 system 是新的', async () => {
    const { save, overrideDir, send } = await setup();

    expect((await save('persona', '新的假人设 {{随便写}}')).status).toBe(200);

    expect(readFileSync(join(overrideDir, 'system.md'), 'utf8')).toBe('新的假人设 {{随便写}}\n');
    expect((await send('一')).startsWith('新的假人设 {{随便写}}')).toBe(true);
  });

  it('送来的和仓库里的相同（去掉首尾空白比）：覆盖的文件删掉，modified 为 false', async () => {
    const { save, itemOf, overrideDir, events } = await setup();
    await save('conversation', '改过的会话：{{title}}');
    expect(existsSync(join(overrideDir, 'conversation.md'))).toBe(true);

    const { status, body } = await save('conversation', '  假的当前会话：{{title}}  \n');

    expect(status).toBe(200);
    expect(body).toMatchObject({ text: '假的当前会话：{{title}}', modified: false });
    expect(existsSync(join(overrideDir, 'conversation.md'))).toBe(false);
    expect((await itemOf('conversation')).modified).toBe(false);
    await waitUntil(() => events.of('prompts').length === 2);
  });

  it('和仓库里的相同、本来就没改过：没有变化，不建覆盖目录', async () => {
    const { save, overrideDir, events, logs } = await setup();

    const { status } = await save('tool-limit', '假的收尾提示');
    await sleep(30);

    expect(status).toBe(200);
    expect(existsSync(overrideDir)).toBe(false);
    expect(events.of('prompts')).toEqual([]);
    expect(logs('prompts.saved')).toEqual([]);
  });

  it('和现在生效的相同：200，不写文件、不推事件、不记日志', async () => {
    const { save, overrideDir, events, logs } = await setup();
    await save('summary-scope-idle', '改过的空闲范围');
    const path = join(overrideDir, 'summary-scope-idle.md');
    const written = statSync(path).mtimeMs;
    await waitUntil(() => events.of('prompts').length === 1);

    await sleep(20);
    const { status, body } = await save('summary-scope-idle', '\n改过的空闲范围\n');
    await sleep(30);

    expect(status).toBe(200);
    expect(body).toMatchObject({ text: '改过的空闲范围', modified: true });
    expect(statSync(path).mtimeMs).toBe(written);
    expect(events.of('prompts')).toHaveLength(1);
    expect(logs('prompts.saved')).toHaveLength(1);
  });
});

describe('回复的排版说明（ADR-0020）', () => {
  it('三个都能保存、恢复：网页会话用 Markdown、CLI 会话用纯文字、Telegram 会话用 Markdown 与公式，存了以后下一次回复就用新的', async () => {
    const { service, systems, save, restore, itemOf, overrideDir, send, json } = await setup();
    /** 一个 CLI 会话：发一条，返回这次请求的 system */
    let cli: string | undefined;
    const sendCli = async (text: string) => {
      const response = await json('POST', '/api/chat', {
        platform: 'cli',
        author: 'Bob',
        text,
        ...(cli ? { conversationId: cli } : {}),
      });
      cli = response.headers.get('x-conversation-id')!;
      await response.text();
      return systems.at(-1)!;
    };
    /** 一个 Telegram 会话（没有接前端：经会话管理回复），返回这次请求的 system */
    const telegram = await service.storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1001',
      title: '读书会',
    });
    const sendTelegram = async (text: string) => {
      const conversation = await service.sessions!.open(telegram);
      await conversation.append({ author: { id: '11', name: 'Alice' }, text });
      for await (const chunk of conversation.reply()) void chunk;
      return systems.at(-1)!;
    };

    expect(await send('一')).toContain('假的排版说明：Markdown');
    expect(await sendCli('一')).toContain('假的排版说明：纯文字');
    expect(await sendTelegram('一')).toContain('假的排版说明：Markdown 与公式');

    const edits = {
      'reply-format-markdown': '改过的 Markdown 说明',
      'reply-format-plain': '改过的纯文字说明',
      'reply-format-markdown-math': '改过的公式说明',
    };
    for (const [id, text] of Object.entries(edits)) {
      const saved = await save(id, `\n${text}\n`);
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ id, text, modified: true, restorable: true });
      expect(readFileSync(join(overrideDir, `${id}.md`), 'utf8')).toBe(`${text}\n`);
    }
    expect(await send('二')).toContain('改过的 Markdown 说明');
    expect(await sendCli('二')).toContain('改过的纯文字说明');
    expect(await sendTelegram('二')).toContain('改过的公式说明');

    for (const id of Object.keys(edits)) {
      expect((await restore(id)).status).toBe(200);
      expect((await itemOf(id)).modified).toBe(false);
    }
    expect(await send('三')).toContain('假的排版说明：Markdown');
    expect(await sendCli('三')).toContain('假的排版说明：纯文字');
    expect(await sendTelegram('三')).toContain('假的排版说明：Markdown 与公式');
  });

  it('内容不能是空的；没有变量，写了 {{…}} 是未知的变量；不过的不存', async () => {
    const { save, overrideDir } = await setup();

    expect((await save('reply-format-markdown-math', ' \n ')).body).toEqual({
      error: '提示词未保存：内容有误',
      problems: [{ code: 'empty', text: '内容不能为空' }],
    });
    expect((await save('reply-format-plain', '纯文字 {{title}}')).body).toEqual({
      error: '提示词未保存：内容有误',
      problems: [{ code: 'unknown', variables: ['title'], text: '存在未知的变量 {{title}}' }],
    });
    expect(existsSync(overrideDir)).toBe(false);
  });
});

describe('记忆已关闭的说明（ADR-0019）', () => {
  it('能保存、能恢复；没有变量，内容不能是空的', async () => {
    const { save, restore, itemOf, overrideDir } = await setup();

    const saved = await save('memory-off', '\n改过的关闭说明\n');
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      id: 'memory-off',
      file: 'prompts/memory-off.md',
      text: '改过的关闭说明',
      variables: { required: [], optional: [] },
      modified: true,
      restorable: true,
    });
    expect(readFileSync(join(overrideDir, 'memory-off.md'), 'utf8')).toBe('改过的关闭说明\n');
    expect((await save('memory-off', ' \n ')).body).toEqual({
      error: '提示词未保存：内容有误',
      problems: [{ code: 'empty', text: '内容不能为空' }],
    });
    expect((await save('memory-off', '关闭 {{count}}')).body).toEqual({
      error: '提示词未保存：内容有误',
      problems: [{ code: 'unknown', variables: ['count'], text: '存在未知的变量 {{count}}' }],
    });

    expect((await restore('memory-off')).status).toBe(200);
    expect(await itemOf('memory-off')).toMatchObject({ text: '假的记忆已关闭', modified: false });
    expect(existsSync(join(overrideDir, 'memory-off.md'))).toBe(false);
  });
});

describe('切段时整理记忆的两个提示词（ADR-0026）', () => {
  it('整理的指令必需 {{scope}}；摘要的记忆那一句没有变量；摘要指令认可选的 {{memoryNote}}；都能保存、能恢复', async () => {
    const { save, restore, itemOf } = await setup();

    expect(await itemOf('memory-curate')).toMatchObject({
      file: 'prompts/memory-curate.md',
      variables: { required: ['scope'], optional: [] },
    });
    expect((await save('memory-curate', '整理一下')).body).toEqual({
      error: '提示词未保存：内容有误',
      problems: [{ code: 'missing', variables: ['scope'], text: '缺少必需的变量 {{scope}}' }],
    });
    expect((await save('memory-curate', '改过的整理：{{scope}}')).status).toBe(200);
    expect((await save('summary-memory', '那一句 {{scope}}')).body).toEqual({
      error: '提示词未保存：内容有误',
      problems: [{ code: 'unknown', variables: ['scope'], text: '存在未知的变量 {{scope}}' }],
    });
    expect((await save('summary-memory', '- 改过的那一句')).status).toBe(200);
    expect((await save('summary', '摘要：{{scope}}\n{{memoryNote}}\n{{maxChars}} 字')).status).toBe(
      200,
    );

    for (const id of ['memory-curate', 'summary-memory', 'summary']) {
      expect((await restore(id)).status).toBe(200);
      expect(await itemOf(id)).toMatchObject({ modified: false });
    }
  });
});

describe('检查', () => {
  it('每个代号各一例：缺少必需的变量、有未知的变量（列出变量）、内容为空；不过的不存', async () => {
    const { save, overrideDir, events } = await setup();

    expect(await save('summary', '摘要：{{maxChars}}')).toEqual({
      status: 400,
      body: {
        error: '提示词未保存：内容有误',
        problems: [{ code: 'missing', variables: ['scope'], text: '缺少必需的变量 {{scope}}' }],
      },
    });
    expect((await save('cleared', '清空于 {{time}}，{{who}}、{{ time }}')).body).toEqual({
      error: '提示词未保存：内容有误',
      problems: [
        {
          code: 'unknown',
          variables: ['who', ' time '],
          text: '存在未知的变量 {{who}}、{{ time }}',
        },
      ],
    });
    expect((await save('summary-scope-before', '{{x}}')).body).toEqual({
      error: '提示词未保存：内容有误',
      problems: [
        { code: 'missing', variables: ['time'], text: '缺少必需的变量 {{time}}' },
        { code: 'unknown', variables: ['x'], text: '存在未知的变量 {{x}}' },
      ],
    });
    for (const id of ['tool-limit', 'persona']) {
      expect((await save(id, ' \n\t ')).body).toEqual({
        error: '提示词未保存：内容有误',
        problems: [{ code: 'empty', text: '内容不能为空' }],
      });
    }
    await sleep(30);

    expect(existsSync(overrideDir)).toBe(false);
    expect(events.of('prompts')).toEqual([]);
  });

  it('人设不查变量', async () => {
    const { save } = await setup({ persona: 'file' });

    expect((await save('persona', '人设里写 {{title}} 和 {{x}} 都行')).status).toBe(200);
  });

  it('请求体不是 { "text": "…" }：400', async () => {
    const { service } = await setup();

    for (const body of ['{}', '{"text": 1}', '[]', 'not json']) {
      const response = await service.request('/api/prompts/persona', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: '请求体有误，应为 { "text": "内容" }' });
    }
  });
});

describe('恢复默认内容', () => {
  it('删掉覆盖的文件，内容回到仓库里的；推事件、日志只有 id；本来没改过是空操作', async () => {
    const { save, restore, overrideDir, events, logs, send } = await setup();
    await save('message-format', '改过的格式说明');

    const { status, body } = await restore('message-format');

    expect(status).toBe(200);
    expect(body).toMatchObject({ text: '假的消息格式说明', modified: false, restorable: true });
    expect(existsSync(join(overrideDir, 'message-format.md'))).toBe(false);
    await waitUntil(() => events.of('prompts').length === 2);
    expect(events.of('prompts')[1]!.data).toEqual(body);
    expect(logs('prompts.restored').map((entry) => entry.fields)).toEqual([
      { id: 'message-format' },
    ]);
    expect(await send('一')).toContain('假的消息格式说明');

    // 本来没改过
    expect((await restore('message-format')).status).toBe(200);
    await sleep(30);
    expect(events.of('prompts')).toHaveLength(2);
    expect(logs('prompts.restored')).toHaveLength(1);
  });

  it('设了人设路径的人设：409，文件不动', async () => {
    const { restore, realPersona } = await setup({ persona: 'file' });

    expect(await restore('persona')).toEqual({
      status: 409,
      body: { error: '人设文件由 LUOLI_PROMPT 指定，无默认内容' },
    });
    expect(readFileSync(realPersona!, 'utf8')).toBe('\n指定的假人设\n');
  });
});

describe('保存设了路径的人设', () => {
  it('写回那个文件，权限不变；下一次回复的 system 是新的；不写覆盖目录', async () => {
    const { save, realPersona, overrideDir, send } = await setup({ persona: 'file' });

    const { status, body } = await save('persona', '  改过的假人设\n');

    expect(status).toBe(200);
    expect(body).toMatchObject({ text: '改过的假人设', modified: false, restorable: false });
    expect(readFileSync(realPersona!, 'utf8')).toBe('改过的假人设\n');
    expect(statSync(realPersona!).mode & 0o777).toBe(0o640);
    expect(existsSync(overrideDir)).toBe(false);
    expect((await send('一')).startsWith('改过的假人设')).toBe(true);
  });

  it('是符号链接时：链接还在，指向的文件变了，权限不变', async () => {
    const { save, personaPath, realPersona, list } = await setup({ persona: 'link' });

    expect((await save('persona', '经链接改的假人设')).status).toBe(200);

    expect(lstatSync(personaPath!).isSymbolicLink()).toBe(true);
    expect(readFileSync(realPersona!, 'utf8')).toBe('经链接改的假人设\n');
    expect(statSync(realPersona!).mode & 0o777).toBe(0o640);
    expect((await list())[0]).toMatchObject({ file: personaPath, text: '经链接改的假人设' });
  });
});

describe('出错、访问控制', () => {
  it('没有这个 id：404；请求体也不对时仍是 404（先看 id）', async () => {
    const { save, restore, service } = await setup();

    for (const result of [await save('system', '内容'), await restore('nope')]) {
      expect(result).toEqual({ status: 404, body: { error: '没有这个提示词' } });
    }
    for (const body of ['{}', 'not json']) {
      const response = await service.request('/api/prompts/system', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body,
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: '没有这个提示词' });
    }
  });

  it.skipIf(isRoot)('写文件失败：500，原来的不动，不推事件；日志只有 id 和原因', async () => {
    const { save, root, overrideDir, itemOf, events, logs, realPersona } = await setup({
      persona: 'file',
    });
    // 覆盖目录建不了；人设所在的目录不能写（临时文件建不了）
    chmodSync(join(root, 'data'), 0o500);
    chmodSync(join(root, 'real'), 0o500);

    for (const id of ['message-format', 'persona']) {
      expect(await save(id, `改不了的${id}`)).toEqual({
        status: 500,
        body: { error: '提示词未保存：文件写入失败' },
      });
    }
    await sleep(30);

    expect(existsSync(overrideDir)).toBe(false);
    expect((await itemOf('message-format')).text).toBe('假的消息格式说明');
    expect(readFileSync(realPersona!, 'utf8')).toBe('\n指定的假人设\n');
    expect(events.of('prompts')).toEqual([]);
    expect(logs('prompts.write_failed').map((entry) => Object.keys(entry.fields))).toEqual([
      ['id', 'error'],
      ['id', 'error'],
    ]);
    expect(JSON.stringify(logs('prompts.write_failed'))).not.toContain('改不了的');
  });

  it('正在退出：503；不是 JSON 415；Host 不对 403；请求体超过 256 KB 413；都不写', async () => {
    const { service, save, restore, overrideDir } = await setup();

    const text = await service.request('/api/prompts/tool-limit', {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ text: '改' }),
    });
    expect(text.status).toBe(415);
    const host = await service.app.request('/api/prompts/tool-limit', {
      method: 'PUT',
      headers: { host: 'evil.example:7310', 'content-type': 'application/json' },
      body: JSON.stringify({ text: '改' }),
    });
    expect(host.status).toBe(403);
    expect((await save('tool-limit', 'x'.repeat(257 * 1024))).status).toBe(413);

    service.closing();
    expect(await save('tool-limit', '改')).toEqual({
      status: 503,
      body: { error: '核心服务正在退出' },
    });
    expect((await restore('tool-limit')).status).toBe(503);
    expect(existsSync(overrideDir)).toBe(false);
  });
});

describe('LUOLI_PROMPT 指向仓库里的 prompts/system.md', () => {
  it('当作没设：人设存进覆盖目录、能恢复、写 prompts/system.md；仓库里的那个文件不写', async () => {
    // 临时目录里的 repo/prompts/ 当作「仓库的 prompts/」（假的内置提示词），数据库在 data/ 下
    const root = mkdtempSync(join(tmpdir(), 'luoli-prompts-builtin-persona-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const dir = join(root, 'repo', 'prompts');
    mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(builtin)) writeFileSync(join(dir, file), `${text}\n`);
    const parsed = parseServerConfig(
      {
        LUOLI_BASE_URL: 'https://api.example.com/v1',
        LUOLI_MODEL: 'some-model',
        LUOLI_DB: join(root, 'data', 'luoli.db'),
        LUOLI_PROMPT: join(dir, 'system.md'),
      },
      { systemUser: () => 'alice', builtinDir: dir },
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const { model, systems } = recordingModel();
    // 照服务的接法：会话、接口都用配置里的人设路径和覆盖目录
    const service = await testService({
      model,
      prompts: {
        dir,
        overrideDir: parsed.config.promptsDir,
        personaPath: parsed.config.promptPath,
      },
    });
    const request = (method: string, path: string, body: unknown) =>
      service.request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const list = (await (await service.request('/api/prompts')).json()) as PromptsResponse;
    expect(list.prompts[0]).toMatchObject({
      id: 'persona',
      file: 'prompts/system.md',
      text: '默认的假人设',
      restorable: true,
    });
    const saved = await request('PUT', '/api/prompts/persona', { text: '改过的假人设' });
    expect(await saved.json()).toMatchObject({ modified: true, restorable: true });
    expect(readFileSync(join(dir, 'system.md'), 'utf8')).toBe('默认的假人设\n');
    expect(readFileSync(join(root, 'data', 'prompts', 'system.md'), 'utf8')).toBe('改过的假人设\n');
    await (await request('POST', '/api/chat', { text: '一' })).text();
    expect(systems.at(-1)!.startsWith('改过的假人设')).toBe(true);

    const restored = await request('POST', '/api/prompts/persona/restore', {});
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ text: '默认的假人设', modified: false });
    expect(readFileSync(join(dir, 'system.md'), 'utf8')).toBe('默认的假人设\n');
  });
});
