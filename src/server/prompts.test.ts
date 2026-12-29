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
import { openPanel, sleep, testService, waitUntil, type StreamPart } from './test-kit.js';
import type { PromptItem, PromptSaveError, PromptsResponse } from './types.js';

// 提示词的接口（ADR-0016）：读、存、恢复；内置的存进覆盖目录，设了 LUOLI_PROMPT 的人设写回那个文件；
// 存了以后下一次回复就用新的。提示词都是测试自己写的假内容，不拿仓库里的文字做断言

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
  'memory-shared.md': '假的合并后的记忆，{{count}} 条：\n{{memories}}',
  'memory-groups.md': '假的来自群聊：\n{{memories}}',
  'memory-off.md': '假的记忆已关闭',
  'memory-curate.md': '假的整理记忆：{{scope}}',
  'memory-curate-shared.md': '假的整理合并后的记忆：{{scope}}',
  'memory-digest.md': '假的往事：{{digest}}',
  'memory-merge.md': '假的合并往事：今天 {{today}}，早于 {{cutoff}}',
  'memory-merge-input.md': '假的合并请求里的记忆：{{digest}}\n{{memories}}',
  'memory-join.md': '假的合并以后的整理',
  'image-caption.md': '假的描述图片',
  'sticker-caption.md': '假的描述贴纸',
  'sticker-emoji.md': '假的贴纸 emoji：{{emoji}}',
  'image-caption-note.md': '假的图片描述的说明',
  'reply-caption-note.md': '假的被回复的图片的说明',
  'worker.md': '假的 worker 指令',
  'worker-input.md': '假的工作：{{time}}\n{{instructions}}',
  'gist.md': '假的概括指令：{{limit}}',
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
  'memory-shared',
  'memory-groups',
  'memory-digest',
  'memory-off',
  'memory-curate',
  'memory-curate-shared',
  'memory-merge',
  'memory-merge-input',
  'memory-join',
  'image-caption',
  'sticker-caption',
  'sticker-emoji',
  'worker',
  'worker-input',
  'gist',
];

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const isRoot = process.getuid?.() === 0;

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
  const events = await openPanel(service.request, (cleanup) => cleanups.push(cleanup));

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

describe('GET /api/prompts', () => {
  it('没设人设路径：三十二项，人设在最前，三个排版说明紧跟消息格式说明，摘要的记忆那一句紧跟摘要指令，记忆的十个（用合并后的那份的紧跟在各自的后面，合并往事的两个、合并以后整理的一个在最后）之后是图片的描述的三个、worker 的两个，最后是概括的；内置的写 prompts/文件名，变量照清单，都没改过、都能恢复', async () => {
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
      text: '假的合并往事：今天 {{today}}，早于 {{cutoff}}',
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
    expect(prompts.find((item) => item.id === 'worker-input')).toEqual({
      id: 'worker-input',
      file: 'prompts/worker-input.md',
      text: '假的工作：{{time}}\n{{instructions}}',
      variables: { required: ['time', 'instructions'], optional: [] },
      modified: false,
      restorable: true,
    } satisfies PromptItem);
    expect(prompts.every((item) => !item.modified && item.restorable)).toBe(true);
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
    expect(events.of('prompts')[0]).toEqual(item);
    expect(logs('prompts.saved').map((entry) => entry.fields)).toEqual([{ id: 'message-format' }]);

    const after = await send('二');
    expect(after).toContain('改过的格式说明');
    expect(after).not.toContain('假的消息格式说明');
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

    // 用合并后的那份记忆的会话的三个（ADR-0042）
    expect((await itemOf('memory-shared')).variables).toEqual({
      required: ['memories'],
      optional: ['count', 'digest', 'groups'],
    });
    expect((await itemOf('memory-groups')).variables).toEqual({
      required: ['memories'],
      optional: [],
    });
    expect((await itemOf('memory-curate-shared')).variables.required).toEqual(['scope']);
    expect((await save('memory-curate-shared', '改过的整理：{{scope}}')).status).toBe(200);

    for (const id of ['memory-curate', 'memory-curate-shared', 'summary-memory', 'summary']) {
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
    expect(events.of('prompts')[1]).toEqual(body);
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
