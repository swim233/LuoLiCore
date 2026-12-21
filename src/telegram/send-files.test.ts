import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  defineTool,
  installTools,
  type Logger,
  type Storage,
} from '../core/index.js';
import { testPrompts } from '../core/test-prompts.js';
import { startTelegram } from './app.js';
import type { FileGroupResult } from './bot.js';
import type { TelegramSettings } from './config.js';
import { startFakeTelegram, type DeliveredMedia, type FakeTelegram } from './fake-api.js';
import { fileRequest, type TelegramUpload } from './files.js';
import type { TelegramTimeouts } from './transport.js';
import { fixedSettings } from '../core/test-kit.js';

// 发文件（ADR-0024）：经真的适配器、本地假的 Bot API。核心的会话里装一个假的工具，执行时把文件交给 bot
// （核心服务的发送文件的工具也是这样交的，见 src/server/telegram.ts），测试看群里收到了什么、按什么先后

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type Item = StreamPart | { gate: Promise<void> };

const token = '123456:TEST-token_abc';
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const finish = (reason: 'stop' | 'tool-calls' = 'stop'): StreamPart => ({
  type: 'finish',
  finishReason: { unified: reason, raw: undefined },
  usage,
});
const text = (value: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];
const answer = (value: string): Item[] => [...text(value), finish()];
let callIds = 0;
const call = (input: unknown): StreamPart => ({
  type: 'tool-call',
  toolCallId: `call-${++callIds}`,
  toolName: 'send',
  input: JSON.stringify(input),
});

/** 依次回应每次请求；gate 处停住，等它放行 */
function scripted(...steps: Item[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const items = [...(steps[index++] ?? answer('（没有更多脚本）'))];
      return {
        stream: new ReadableStream<StreamPart>({
          async pull(controller) {
            for (let item = items.shift(); item !== undefined; item = items.shift()) {
              if ('gate' in item) await item.gate;
              else {
                controller.enqueue(item);
                return;
              }
            }
            controller.close();
          },
        }),
      };
    },
  });
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const bytes = (tag: string) => new TextEncoder().encode(`文件内容|${tag}`);

/** 测试用的文件，按名字取 */
const fixtures: Record<string, TelegramUpload> = {
  photo: {
    name: 'cat.jpg',
    mediaType: 'image/jpeg',
    data: bytes('photo'),
    send: 'photo',
    width: 1280,
    height: 960,
  },
  photo2: { name: 'dog.png', mediaType: 'image/png', data: bytes('photo2'), send: 'photo' },
  video: {
    name: 'clip.mp4',
    mediaType: 'video/mp4',
    data: bytes('video'),
    send: 'video',
    width: 640,
    height: 360,
    duration: 12.6,
  },
  bare: { name: 'raw.mp4', mediaType: 'video/mp4', data: bytes('bare'), send: 'video' },
  audio: { name: 'song.mp3', mediaType: 'audio/mpeg', data: bytes('audio'), send: 'audio' },
  audio2: { name: 'song.m4a', mediaType: 'audio/mp4', data: bytes('audio2'), send: 'audio' },
  gif: {
    name: 'fun.gif',
    mediaType: 'image/gif',
    data: bytes('gif'),
    send: 'animation',
    width: 10,
    height: 20,
  },
  pdf: { name: '报告.pdf', mediaType: 'application/pdf', data: bytes('pdf'), send: 'document' },
  zip: { name: 'a.zip', mediaType: 'application/zip', data: bytes('zip'), send: 'document' },
};

type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

const running: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

/**
 * 启动 Telegram 前端，会话里装一个假的工具 send：参数是几组文件的名字（见 fixtures）和说明文字；执行时先
 * 「开始准备」（prepareMs 毫秒，像下载），再交给 bot。每次投递的结果记在 results 里。「自行决定」的回复照会话管理
 * 的做法让核心认标记（最后一步的文字以 [不回复] 结尾就丢掉）
 */
async function start(
  model: MockLanguageModelV4,
  {
    toolTimeoutMs,
    timeouts,
  }: { toolTimeoutMs?: number; timeouts?: Partial<TelegramTimeouts> } = {},
) {
  const api = await startFakeTelegram();
  running.push(() => api.close());
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) =>
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  const logger: Logger = { info: record('info'), warn: record('warn'), error: record('error') };
  const storage: Storage = createMemoryStorage();
  const fileStore = createMemoryFileStore();
  const settings: TelegramSettings = {
    chats: new Set([String(group.id)]),
    users: new Set(),
    wakeWords: ['nori'],
    errorText: '（出了点问题）',
    staleMs: 60 * 60_000,
    rich: false,
    usage: false,
    waitMs: 20,
    maxWaitMs: 200,
  };
  const results: FileGroupResult[][] = [];
  const errors: unknown[] = [];
  const send = defineTool({
    name: 'send',
    description: '发文件',
    input: z.object({
      groups: z.array(z.array(z.string())),
      caption: z.string().optional(),
      prepareMs: z.number().optional(),
      // 测试等工具调用被读到的两种异常：交一个回复流里不会出现的调用 id；不用工具的中止信号（不会被中止）
      toolCallId: z.string().optional(),
      ownSignal: z.boolean().optional(),
    }),
    ...(toolTimeoutMs === undefined ? {} : { timeoutMs: toolTimeoutMs }),
    async execute({ groups, caption, prepareMs, toolCallId, ownSignal }, ctx) {
      const id = ctx.conversation.id!;
      const release = app.bot.prepareFiles(id);
      const callId = toolCallId ?? ctx.toolCallId;
      try {
        if (prepareMs) await new Promise((resolve) => setTimeout(resolve, prepareMs));
        const delivered = await app.bot.deliverFiles(id, {
          ...(callId === undefined ? {} : { toolCallId: callId }),
          groups: groups.map((names) => names.map((name) => fixtures[name]!)),
          ...(caption === undefined ? {} : { caption }),
          signal: ownSignal ? new AbortController().signal : ctx.abortSignal,
        });
        results.push(delivered);
        return JSON.stringify(delivered);
      } catch (error) {
        errors.push(error);
        throw error;
      } finally {
        release();
      }
    },
  });
  // 工具执行时 app 已经建好（执行在启动之后）
  const app = await startTelegram({
    config: { token, apiUrl: api.url, settings: () => settings },
    open: async (conversationId, { checkIdleOnCreate }) => {
      const conversation = createConversation({
        settings: fixedSettings({ model, maxRetries: 0 }),
        prompts: testPrompts('你是测试助手'),
        store: await storage.openConversation(conversationId),
        fileStore,
        logger,
        conversationId,
        checkIdleOnCreate,
        tools: installTools([send], {}).tools,
      });
      return {
        ...conversation,
        reply: (options = {}) =>
          conversation.reply({
            ...options,
            ...(options.tasks?.length && options.tasks.every((task) => task.decide)
              ? { discard: (last: string) => last.trim().endsWith('[不回复]') }
              : {}),
          }),
      };
    },
    storage,
    logger,
    pollTimeoutSeconds: 1,
    typingIntervalMs: 60_000,
    ...(timeouts ? { timeouts } : {}),
  });
  running.push(() => app.stop());
  return { api, app, storage, entries, results, errors, fileStore };
}

async function waitUntil(check: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 群里看到的，按先后：文字是「文字：…」，文件是「方法：文件名…」 */
const timeline = (api: FakeTelegram) =>
  api.delivered.map((item) =>
    item.kind === 'media'
      ? `${item.method}：${item.media!.map(({ filename }) => filename).join('、')}`
      : `文字：${item.text}`,
  );

/** 一条媒体收到的样子（不比字节） */
const shape = ({ data, ...rest }: DeliveredMedia) => ({ ...rest, bytes: data.length });

/** 发送的状态，按先后 */
const actions = (api: FakeTelegram) =>
  api.calls.filter((item) => item.method === 'sendChatAction').map((item) => item.body.action);

describe('发法', () => {
  it('每种各一条：方法、文件名、类型、字节；视频带宽高、时长（取整秒）和 supports_streaming，动图带宽高；说明文字只在第一组；每组都引用触发消息', async () => {
    const model = scripted(
      [
        ...text('我发一下。'),
        call({
          groups: [['photo'], ['video'], ['audio'], ['gif'], ['pdf'], ['bare']],
          caption: '看看这些',
        }),
        finish('tool-calls'),
      ],
      answer('发好了。'),
    );
    const { api, results } = await start(model);

    const [trigger] = api.push({ chat: group, from: alice, text: 'nori 发几个文件' });
    await waitUntil(() => api.delivered.length === 8);
    await waitUntil(() => results.length === 1);

    expect(timeline(api)).toEqual([
      '文字：我发一下。',
      'sendPhoto：cat.jpg',
      'sendVideo：clip.mp4',
      'sendAudio：song.mp3',
      'sendAnimation：fun.gif',
      'sendDocument：报告.pdf',
      'sendVideo：raw.mp4',
      '文字：发好了。',
    ]);
    const media = api.delivered.filter((item) => item.kind === 'media');
    expect(media.map((item) => item.replyTo)).toEqual(Array(6).fill(trigger));
    expect(media.map((item) => item.media!.map(shape))).toEqual([
      [
        {
          type: 'photo',
          filename: 'cat.jpg',
          mediaType: 'image/jpeg',
          caption: '看看这些',
          bytes: bytes('photo').length,
        },
      ],
      [
        {
          type: 'video',
          filename: 'clip.mp4',
          mediaType: 'video/mp4',
          width: 640,
          height: 360,
          duration: 13,
          supportsStreaming: true,
          bytes: bytes('video').length,
        },
      ],
      [
        {
          type: 'audio',
          filename: 'song.mp3',
          mediaType: 'audio/mpeg',
          bytes: bytes('audio').length,
        },
      ],
      [
        {
          type: 'animation',
          filename: 'fun.gif',
          mediaType: 'image/gif',
          width: 10,
          height: 20,
          bytes: bytes('gif').length,
        },
      ],
      [
        {
          type: 'document',
          filename: '报告.pdf',
          mediaType: 'application/pdf',
          bytes: bytes('pdf').length,
        },
      ],
      [
        {
          type: 'video',
          filename: 'raw.mp4',
          mediaType: 'video/mp4',
          supportsStreaming: true,
          bytes: bytes('bare').length,
        },
      ],
    ]);
    // 字节原样
    expect(Buffer.from(media[0]!.media![0]!.data).equals(Buffer.from(bytes('photo')))).toBe(true);
    // 说明文字是纯文字：不带 parse_mode
    const uploads = api.calls.filter((item) => item.uploads);
    expect(uploads.every((item) => !('parse_mode' in item.body))).toBe(true);
    expect(results).toEqual([Array(6).fill({ sent: true })]);
  });

  it('相册：照片加视频、一组文件、一组音频各用 sendMediaGroup，说明文字写在第一个相册的第一项上；动图单独一条；组照先后', async () => {
    const model = scripted(
      [
        call({
          groups: [['photo', 'video', 'photo2'], ['pdf', 'zip'], ['gif'], ['audio', 'audio2']],
          caption: '一组',
        }),
        finish('tool-calls'),
      ],
      answer('好了。'),
    );
    const { api } = await start(model);

    api.push({ chat: group, from: alice, text: 'nori 发相册' });
    await waitUntil(() => api.delivered.length === 5);

    expect(timeline(api)).toEqual([
      'sendMediaGroup：cat.jpg、clip.mp4、dog.png',
      'sendMediaGroup：报告.pdf、a.zip',
      'sendAnimation：fun.gif',
      'sendMediaGroup：song.mp3、song.m4a',
      '文字：好了。',
    ]);
    const [album, documents, , audios] = api.delivered;
    expect(album!.media!.map(shape)).toEqual([
      {
        type: 'photo',
        filename: 'cat.jpg',
        mediaType: 'image/jpeg',
        caption: '一组',
        bytes: bytes('photo').length,
      },
      {
        type: 'video',
        filename: 'clip.mp4',
        mediaType: 'video/mp4',
        width: 640,
        height: 360,
        duration: 13,
        supportsStreaming: true,
        bytes: bytes('video').length,
      },
      { type: 'photo', filename: 'dog.png', mediaType: 'image/png', bytes: bytes('photo2').length },
    ]);
    expect(documents!.media!.map(({ type, caption }) => [type, caption])).toEqual([
      ['document', undefined],
      ['document', undefined],
    ]);
    expect(audios!.media!.map(({ type }) => type)).toEqual(['audio', 'audio']);
  });

  it('论坛话题：文件发到触发消息所在的话题', async () => {
    const model = scripted(
      [call({ groups: [['photo'], ['pdf', 'zip']] }), finish('tool-calls')],
      answer('好。'),
    );
    const { api } = await start(model);

    api.push({
      chat: group,
      from: alice,
      text: 'nori 发到话题里',
      is_topic_message: true,
      message_thread_id: 7,
    });
    await waitUntil(() => api.delivered.length === 3);

    expect(
      api.delivered.filter((item) => item.kind === 'media').map((item) => item.threadId),
    ).toEqual([7, 7]);
  });

  it('请求的字段（不经适配器）：单独一条、相册', () => {
    expect(fileRequest([fixtures.video!], '说明')).toEqual({
      method: 'sendVideo',
      fields: {
        caption: '说明',
        width: '640',
        height: '360',
        duration: '13',
        supports_streaming: 'true',
      },
      files: [
        {
          field: 'video',
          filename: 'clip.mp4',
          mediaType: 'video/mp4',
          data: fixtures.video!.data,
        },
      ],
    });
    expect(fileRequest([fixtures.photo!])).toEqual({
      method: 'sendPhoto',
      fields: {},
      files: [
        {
          field: 'photo',
          filename: 'cat.jpg',
          mediaType: 'image/jpeg',
          data: fixtures.photo!.data,
        },
      ],
    });
    const album = fileRequest([fixtures.photo!, fixtures.video!], '相册');
    expect(album.method).toBe('sendMediaGroup');
    expect(JSON.parse(album.fields.media!)).toEqual([
      { type: 'photo', media: 'attach://file0', caption: '相册' },
      {
        type: 'video',
        media: 'attach://file1',
        width: 640,
        height: 360,
        duration: 13,
        supports_streaming: true,
      },
    ]);
    expect(album.files.map(({ field, filename }) => [field, filename])).toEqual([
      ['file0', 'cat.jpg'],
      ['file1', 'clip.mp4'],
    ]);
  });

  it('视频的时长取整秒；取整以后是 0 的（不到 0.5 秒）不写 duration，单独一条和相册里都是', () => {
    const video = (duration: number) => ({ ...fixtures.video!, duration });
    expect(fileRequest([video(0.4)]).fields).toEqual({
      width: '640',
      height: '360',
      supports_streaming: 'true',
    });
    expect(fileRequest([video(0.5)]).fields.duration).toBe('1');
    expect(fileRequest([video(1.49)]).fields.duration).toBe('1');
    expect(fileRequest([video(0)]).fields).not.toHaveProperty('duration');
    const media = JSON.parse(fileRequest([fixtures.photo!, video(0.2)]).fields.media!) as Array<
      Record<string, unknown>
    >;
    expect(media[1]).toEqual({
      type: 'video',
      media: 'attach://file1',
      width: 640,
      height: 360,
      supports_streaming: true,
    });
  });
});

describe('和回复的文字的先后', () => {
  it('这一步在工具调用之前说的话先发出，再发文件：发字很慢、文件马上就交来也是这样', async () => {
    const model = scripted(
      [
        ...text('先说一句，'),
        ...text('再说一句。'),
        call({ groups: [['photo']] }),
        finish('tool-calls'),
      ],
      answer('发好了。'),
    );
    const { api, results } = await start(model);
    api.delaySends(400);

    api.push({ chat: group, from: alice, text: 'nori 发图' });
    await waitUntil(() => api.delivered.length === 3, 5000);

    expect(timeline(api)).toEqual([
      '文字：先说一句，再说一句。',
      'sendPhoto：cat.jpg',
      '文字：发好了。',
    ]);
    // 文件是在那句话发出以后才发的（投递等了它）
    const sends = api.calls.filter(
      (item) => item.method.startsWith('send') && item.method !== 'sendChatAction',
    );
    expect(sends.map((item) => item.method)).toEqual(['sendMessage', 'sendPhoto', 'sendMessage']);
    expect(results).toEqual([[{ sent: true }]]);
  });

  it('同一步的两次投递一个一个发，不交错', async () => {
    const model = scripted(
      [
        ...text('两组都发。'),
        call({ groups: [['photo'], ['pdf']], prepareMs: 30 }),
        call({ groups: [['gif'], ['zip']] }),
        finish('tool-calls'),
      ],
      answer('好了。'),
    );
    const { api } = await start(model);
    api.delaySends(200);

    api.push({ chat: group, from: alice, text: 'nori 发两次' });
    await waitUntil(() => api.delivered.length === 6, 5000);

    const files = timeline(api).slice(1, 5);
    expect([
      [
        'sendPhoto：cat.jpg',
        'sendDocument：报告.pdf',
        'sendAnimation：fun.gif',
        'sendDocument：a.zip',
      ],
      [
        'sendAnimation：fun.gif',
        'sendDocument：a.zip',
        'sendPhoto：cat.jpg',
        'sendDocument：报告.pdf',
      ],
    ]).toContainEqual(files);
    expect(timeline(api)[0]).toBe('文字：两组都发。');
    expect(timeline(api)[5]).toBe('文字：好了。');
  });
});

describe('等这个工具调用被读到的时候出了岔子', () => {
  it('被中止（工具超时）：投递以中止结束，什么都不排进发送队列；之后的话照常发出', async () => {
    const model = scripted(
      [
        ...text('先说一句。'),
        // 交一个回复流里不会出现的调用 id：投递一直等它被读到
        call({ groups: [['photo']], toolCallId: 'never-read' }),
        finish('tool-calls'),
      ],
      answer('超时了。'),
    );
    const { api, errors, results } = await start(model, { toolTimeoutMs: 300 });

    api.push({ chat: group, from: alice, text: 'nori 发' });
    await waitUntil(() => errors.length === 1, 3000);
    await waitUntil(() => api.delivered.some((item) => item.text === '超时了。'));
    await sleep(100);

    expect((errors[0] as Error).name).toBe('TimeoutError');
    expect(results).toEqual([]);
    expect(api.calls.filter((item) => item.uploads)).toEqual([]);
    expect(timeline(api)).toEqual(['文字：先说一句。', '文字：超时了。']);
  });

  it('回复的流先读完了（投递的信号没有中止）：投递以内部错误结束，什么都不排进发送队列', async () => {
    const model = scripted(
      [
        ...text('先说一句。'),
        // 调用 id 不会出现、信号不会中止；工具超时以后核心不再等它，回复接着往下走到结束
        call({ groups: [['photo']], toolCallId: 'never-read', ownSignal: true }),
        finish('tool-calls'),
      ],
      answer('好。'),
    );
    const { api, app, errors, results } = await start(model, { toolTimeoutMs: 300 });

    api.push({ chat: group, from: alice, text: 'nori 发' });
    await waitUntil(() => errors.length === 1, 3000);
    await app.bot.idle();
    await sleep(100);

    expect(errors[0]).toBeInstanceOf(Error);
    expect((errors[0] as Error).name).toBe('Error');
    expect((errors[0] as Error).message).toBe('这次回复已经结束');
    expect(results).toEqual([]);
    expect(api.calls.filter((item) => item.uploads)).toEqual([]);
    expect(timeline(api)).toEqual(['文字：先说一句。', '文字：好。']);
  });
});

describe('「自行决定」的回复', () => {
  /**
   * 群里先有一句不触发的话（会话建起来，历史不是空的：核心服务里到点前会先写一条事件），再让任务到点：
   * 处理方式是自行决定的监听任务
   */
  async function due(started: Awaited<ReturnType<typeof start>>) {
    started.api.push({ chat: group, from: alice, text: '有新的预警就告诉我们' });
    let id: string | undefined;
    for (let tries = 0; id === undefined && tries < 300; tries++) {
      id = (await started.storage.findConversation('telegram', String(group.id)))?.id;
      if (id === undefined) await sleep(10);
    }
    if (id === undefined) throw new Error('会话没有建起来');
    await started.app.bot.idle();
    started.app.bot.due({
      conversationId: id,
      tasks: [{ id: 1, ref: 'a3f9c2', action: '有新的就说', event: 'monitor', decide: true }],
    });
    return id;
  }

  it('没回标记：文字和文件攒着，流结束时照先后发出；回复期间不显示上传的状态', async () => {
    const hold = gate();
    const model = scripted(
      [
        ...text('我看看。'),
        call({ groups: [['photo'], ['pdf']], caption: '新的' }),
        finish('tool-calls'),
      ],
      [{ gate: hold.promise }, ...answer('有一条新的。')],
    );
    const started = await start(model);
    const { api, results } = started;
    await due(started);

    await waitUntil(() => results.length === 1);
    // 投递马上返回全部发出，群里什么都还没有
    expect(results).toEqual([[{ sent: true }, { sent: true }]]);
    await sleep(50);
    expect(api.delivered).toEqual([]);
    expect(actions(api).filter((action) => action !== 'typing')).toEqual([]);
    hold.open();
    await waitUntil(() => api.delivered.length === 4);
    await started.app.bot.idle();

    expect(timeline(api)).toEqual([
      '文字：我看看。',
      'sendPhoto：cat.jpg',
      'sendDocument：报告.pdf',
      '文字：有一条新的。',
    ]);
    expect(api.delivered[1]!.text).toBe('新的');
    // 真的发文件时才显示上传的状态。发状态不等回应，机器忙时可能晚到：先等两个上传的状态和收回以后的「正在输入」都到了
    const uploads = () => actions(api).filter((action) => action !== 'typing');
    await waitUntil(() => uploads().length >= 2 && actions(api).at(-1) === 'typing');
    expect(uploads()).toEqual(['upload_photo', 'upload_document']);
  });

  it('回了标记：文字和文件都不发，记一行 telegram.decide_discarded（带攒下的文件组数）', async () => {
    const model = scripted(
      [...text('我看看。'), call({ groups: [['photo'], ['pdf', 'zip']] }), finish('tool-calls')],
      answer('[不回复]'),
    );
    const started = await start(model);
    await due(started);
    await waitUntil(() =>
      started.entries.some((entry) => entry.msg === 'telegram.decide_discarded'),
    );
    await started.app.bot.idle();

    expect(started.api.delivered).toEqual([]);
    expect(
      started.entries.find((entry) => entry.msg === 'telegram.decide_discarded')?.fields,
    ).toMatchObject({
      kept: 2,
      fileGroups: 2,
    });
  });

  it('被中止（Telegram 前端关闭）：都不发', async () => {
    const model = scripted(
      [...text('我看看。'), call({ groups: [['photo']] }), finish('tool-calls')],
      [{ gate: gate().promise }, ...answer('不该有')],
    );
    const started = await start(model);
    await due(started);
    await waitUntil(() => started.results.length === 1);
    await started.app.stop();

    expect(started.api.delivered).toEqual([]);
  });
});

describe('失败', () => {
  it('一组被拒：这一组是「Telegram 返回 400」，别的组照发；断开连接的那一组是连不上', async () => {
    const model = scripted(
      [call({ groups: [['photo'], ['pdf'], ['gif']] }), finish('tool-calls')],
      answer('好。'),
    );
    const { api, results, entries } = await start(model);
    api.failFileSends({ status: 400, description: 'Bad Request: wrong file' }, 'drop');

    api.push({ chat: group, from: alice, text: 'nori 发' });
    await waitUntil(() => results.length === 1);

    expect(results).toEqual([
      [
        { sent: false, failure: { kind: 'rejected', status: 400 } },
        { sent: false, failure: { kind: 'network' } },
        { sent: true },
      ],
    ]);
    expect(timeline(api)).toContain('sendAnimation：fun.gif');
    expect(
      entries
        .filter((entry) => entry.msg === 'telegram.send_failed')
        .map((entry) => entry.fields.method),
    ).toEqual(['sendPhoto', 'sendDocument']);
    // 日志不记文件名、说明文字
    const logged = JSON.stringify(entries.filter((entry) => entry.msg.startsWith('telegram.')));
    expect(logged).not.toContain('cat.jpg');
    expect(entries.find((entry) => entry.msg === 'telegram.files_sent')?.fields).toMatchObject({
      method: 'sendAnimation',
      files: 1,
      bytes: bytes('gif').length,
      durationMs: expect.any(Number),
    });
  });

  it('telegram.send_failed 记下底层错误的类别：断开连接是 undici 的 SocketError，回非 JSON 的 502 记着状态码', async () => {
    const model = scripted(
      [call({ groups: [['photo'], ['pdf'], ['gif']] }), finish('tool-calls')],
      answer('好。'),
    );
    const { api, results, entries } = await start(model);
    api.failFileSends('drop', 'gateway');

    api.push({ chat: group, from: alice, text: 'nori 发' });
    await waitUntil(() => results.length === 1);

    // 给模型的原因不变：两组都是连不上
    expect(results).toEqual([
      [
        { sent: false, failure: { kind: 'network' } },
        { sent: false, failure: { kind: 'network' } },
        { sent: true },
      ],
    ]);
    const failed = entries
      .filter((entry) => entry.msg === 'telegram.send_failed')
      .map((entry) => entry.fields);
    expect(failed).toEqual([
      {
        conversationId: expect.any(String),
        method: 'sendPhoto',
        error: {
          type: 'FileSendError',
          message: '连不上 Telegram',
          cause: [
            { type: 'NetworkError', code: 'NETWORK_ERROR' },
            { type: 'SocketError', code: 'UND_ERR_SOCKET', message: expect.any(String) },
          ],
        },
      },
      {
        conversationId: expect.any(String),
        method: 'sendDocument',
        error: {
          type: 'FileSendError',
          message: '连不上 Telegram',
          cause: [
            { type: 'NetworkError', code: 'NETWORK_ERROR' },
            {
              type: 'UnparsableResponseError',
              status: 502,
              message: 'Telegram API response is not JSON (HTTP 502)',
            },
          ],
        },
      },
    ]);
    // 不记 token、响应体、文件名
    const logged = JSON.stringify(entries);
    expect(logged).not.toContain(token);
    expect(logged).not.toContain('Bad Gateway');
    expect(logged).not.toContain('cat.jpg');
  });

  it('工具超时（中止信号）：不等上传完，后面的组不再发；投递以中止结束', async () => {
    const model = scripted(
      [call({ groups: [['photo'], ['pdf']] }), finish('tool-calls')],
      answer('超时了。'),
    );
    const { api, errors, results } = await start(model, { toolTimeoutMs: 300 });
    const release = api.holdFileSends();

    api.push({ chat: group, from: alice, text: 'nori 发' });
    await waitUntil(() => errors.length === 1, 3000);
    release();
    await waitUntil(() => api.delivered.some((item) => item.text === '超时了。'));
    await sleep(100);

    // 超时的时候第一组还压在假接口里（上面先等到超时、再放行），没等它传完；第二组没有发
    expect(results).toEqual([]);
    expect((errors[0] as Error).name).toBe('TimeoutError');
    expect(api.calls.filter((item) => item.uploads).map((item) => item.method)).toEqual([
      'sendPhoto',
    ]);
  });
});

describe('到 Telegram 的连接挂住（第 9 步的修补）', () => {
  // 别的请求的时限给得远大于下面 3 秒的上限：那一组以连不上结束，靠的是上传自己的停住判断
  const quick: Partial<TelegramTimeouts> = {
    requestMs: 10_000,
    uploadStallMs: 300,
    uploadResponseMs: 300,
  };

  it('一组的上传没有回音：这一组很快以连不上结束（不等工具的时限），后面的组用新的连接照发', async () => {
    const model = scripted(
      [call({ groups: [['photo'], ['pdf']] }), finish('tool-calls')],
      answer('好。'),
    );
    const { api, results, entries } = await start(model, { timeouts: quick });
    api.hang('sendPhoto');

    const started = Date.now();
    api.push({ chat: group, from: alice, text: 'nori 发' });
    await waitUntil(() => results.length === 1, 5000);

    expect(Date.now() - started).toBeLessThan(3000);
    expect(results).toEqual([[{ sent: false, failure: { kind: 'network' } }, { sent: true }]]);
    expect(timeline(api)).toContain('sendDocument：报告.pdf');
    expect(timeline(api)).not.toContain('sendPhoto：cat.jpg');
    const [photo, document] = ['sendPhoto', 'sendDocument'].map(
      (method) => api.requests.find((request) => request.method === method)!.connection,
    );
    expect(document).not.toBe(photo);
    expect(entries.find((entry) => entry.msg === 'telegram.send_failed')?.fields).toMatchObject({
      method: 'sendPhoto',
      // 底下是上传停住
      error: {
        type: 'FileSendError',
        cause: [
          { type: 'NetworkError', code: 'NETWORK_ERROR' },
          { type: 'UploadStalledError', message: expect.any(String) },
        ],
      },
    });
    expect(JSON.stringify(entries)).not.toContain(token);
  });
});

describe('发送的状态', () => {
  it('准备（下载）期间 upload_document，发照片时 upload_photo、视频 upload_video，结束后回到「正在输入」', async () => {
    const model = scripted(
      [
        call({ groups: [['photo'], ['video', 'photo'], ['pdf']], prepareMs: 50 }),
        finish('tool-calls'),
      ],
      answer('好。'),
    );
    const { api, results } = await start(model);

    api.push({ chat: group, from: alice, text: 'nori 发' });
    await waitUntil(() => results.length === 1);
    // 收回状态时补发的 sendChatAction 不等回应，机器忙时投递返回了它们还没到假接口：等到最后的「正在输入」到了
    // （定时重发是 60 秒，这期间不会多出别的）
    await waitUntil(() => actions(api).length >= 9 && actions(api).at(-1) === 'typing');

    expect(actions(api)).toEqual([
      'typing',
      'upload_document',
      'upload_photo',
      'upload_document',
      'upload_video',
      'upload_document',
      'upload_document',
      'upload_document',
      'typing',
    ]);
  });
});

describe('不存', () => {
  it('Telegram 会话里发的文件不写进文件存储', async () => {
    const model = scripted(
      [call({ groups: [['photo'], ['pdf']] }), finish('tool-calls')],
      answer('好。'),
    );
    const { api, fileStore } = await start(model);

    api.push({ chat: group, from: alice, text: 'nori 发' });
    await waitUntil(() => api.delivered.length === 3);

    expect(fileStore.names()).toEqual([]);
  });
});
