import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryFileStore, isStoredToolContent } from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll, onClose, onlyLoopback, serve, type Handler } from '../../net/test-server.js';
import type { TelegramSettings } from '../../telegram/config.js';
import { startFakeTelegram, type FakeTelegram } from '../../telegram/fake-api.js';
import { recordingLogger, testService } from '../test-kit.js';
import { startTelegramFrontend } from '../telegram.js';
import { matrices, movieFile, png, samples } from './test-files.js';
import type { SentFilesUi } from './ui.js';

// 发送文件经洛璃服务的整条路（ADR-0024）：照服务的接法装配（testService）、Telegram 前端登记投递方、本地假的
// Bot API、本地 HTTP 服务当外网；mock 模型在 Telegram 会话里调 send_file，群里收到文件，结果的字照原文

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const token = '123456:TEST-token_abc';
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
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

/** 依次回应每次请求 */
function scripted(...steps: StreamPart[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[index++] ?? [...text('（没有更多脚本）'), finish()];
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            for (const part of step) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  });
}

const file =
  (data: Uint8Array, type: string): Handler =>
  (_request, response) => {
    response.writeHead(200, { 'content-length': String(data.length), 'content-type': type });
    response.end(Buffer.from(data));
  };

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

async function waitUntil(check: () => boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** 群里看到的，按先后 */
const timeline = (api: FakeTelegram) =>
  api.delivered.map((item) =>
    item.kind === 'media'
      ? `${item.method}：${item.media!.map(({ filename }) => filename).join('、')}`
      : `文字：${item.text}`,
  );

/**
 * 装一套：洛璃服务（两个发送文件的工具、网页的投递方）、Telegram 前端（登记 Telegram 的投递方）、假的 Bot API、
 * 本地的「外网」（/cat.png、/b.pdf、竖拍的视频 /tall.mp4）
 */
async function setup(model: MockLanguageModelV4) {
  const cat = png(10, 10, 31);
  const pdf = samples['application/pdf'];
  const tall = movieFile({ width: 1280, height: 720, seconds: 4, matrix: matrices.quarter });
  const site = await serve((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path === '/cat.png') return file(cat, 'image/png')(request, response);
    if (path === '/b.pdf') return file(pdf, 'application/pdf')(request, response);
    if (path === '/tall.mp4') return file(tall, 'video/mp4')(request, response);
    response.writeHead(404).end();
  });
  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  const requester = createRequester({ isBlocked: onlyLoopback });
  onClose(() => requester.close());
  const fileStore = createMemoryFileStore();
  const service = await testService({ model, fileStore, sendFiles: { requester } });
  cleanups.push(() => service.sessions!.close(0, 300));
  const settings: TelegramSettings = {
    chats: new Set([String(group.id)]),
    users: new Set(),
    wakeWords: ['nori'],
    staleMs: 60 * 60_000,
    rich: false,
    usage: false,
    waitMs: 20,
    maxWaitMs: 200,
  };
  const frontend = await startTelegramFrontend({
    config: { token, apiUrl: api.url, settings: () => settings },
    redact: service.secrets.redact,
    sessions: service.sessions!,
    storage: service.observed,
    logger: recordingLogger().logger,
    live: service.live,
    status: service.status,
    deliveries: service.deliveries,
    pollTimeoutSeconds: 1,
  });
  cleanups.push(() => frontend.stop());
  /** 会话里第一个工具调用的结果（存进历史的样子） */
  const toolResult = async () => {
    const info = await service.observed.findConversation('telegram', String(group.id));
    const store = await service.observed.openConversation(info!.id);
    for (const message of await store.list()) {
      for (const part of message.parts) {
        if (
          part.type.startsWith('tool-') &&
          'output' in part &&
          part.state === 'output-available'
        ) {
          return part.output;
        }
        if (part.type.startsWith('tool-') && 'errorText' in part && part.state === 'output-error') {
          return { error: part.errorText };
        }
      }
    }
    throw new Error('没有工具的结果');
  };
  return { api, site, cat, pdf, tall, fileStore, frontend, toolResult };
}

describe('Telegram 会话里发文件（经洛璃服务）', () => {
  it('群里先收到工具调用之前说的话，再收到文件（各引用触发消息）；结果的字照原文；文件存储里没有，ui 里没有 file', async () => {
    const urls = ['/cat.png', '/b.pdf'];
    let site = '';
    const model = scripted(
      [
        ...text('这就发。'),
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'send_file',
          get input() {
            return JSON.stringify({ urls: urls.map((path) => `${site}${path}`), caption: '两份' });
          },
        } as StreamPart,
        finish('tool-calls'),
      ],
      [...text('发好了。'), finish()],
    );
    const t = await setup(model);
    site = t.site.origin;

    const [trigger] = t.api.push({ chat: group, from: alice, text: 'nori 把图和文档发一下' });
    await waitUntil(() => t.api.delivered.length === 4);
    await t.frontend.bot.idle();

    expect(timeline(t.api)).toEqual([
      '文字：这就发。',
      'sendPhoto：cat.png',
      'sendDocument：b.pdf',
      '文字：发好了。',
    ]);
    expect(t.api.delivered.map((item) => item.replyTo)).toEqual(Array(4).fill(trigger));
    const [photo, document] = t.api.delivered.slice(1, 3).map((item) => item.media![0]!);
    expect(photo).toMatchObject({ type: 'photo', mediaType: 'image/png', caption: '两份' });
    expect(Buffer.from(photo!.data).equals(Buffer.from(t.cat))).toBe(true);
    expect(document).toMatchObject({ type: 'document', mediaType: 'application/pdf' });
    expect(document!.caption).toBeUndefined();

    const output = await t.toolResult();
    if (!isStoredToolContent(output)) throw new Error('结果不是工具的内容');
    expect(output.parts.map((part) => (part.type === 'text' ? part.text : '[图片]'))).toEqual([
      [
        '已发送 2 个文件：',
        `1. 图片 cat.png（PNG，10×10，${t.cat.length} B）`,
        `2. 文档 b.pdf（PDF，${t.pdf.length} B）`,
      ].join('\n'),
    ]);
    const ui = output.ui as SentFilesUi;
    expect(ui.groups.flatMap((item) => item.files).map((item) => [item.name, item.send])).toEqual([
      ['cat.png', 'photo'],
      ['b.pdf', 'document'],
    ]);
    expect(ui.groups.flatMap((item) => item.files).some((item) => 'file' in item)).toBe(false);
    expect(t.fileStore.names()).toEqual([]);
  });

  it('视频读得出宽高：sendVideo 带上显示的宽高（竖拍的对调）、时长和 supports_streaming；结果那一行不写宽高', async () => {
    let site = '';
    const model = scripted(
      [
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'send_file',
          get input() {
            return JSON.stringify({ urls: [`${site}/tall.mp4`] });
          },
        } as StreamPart,
        finish('tool-calls'),
      ],
      [...text('发好了。'), finish()],
    );
    const t = await setup(model);
    site = t.site.origin;

    t.api.push({ chat: group, from: alice, text: 'nori 发视频' });
    await waitUntil(() => t.api.delivered.some((item) => item.text === '发好了。'));

    const video = t.api.delivered.find((item) => item.kind === 'media')!;
    expect(video.method).toBe('sendVideo');
    expect(video.media![0]).toMatchObject({
      type: 'video',
      filename: 'tall.mp4',
      width: 720,
      height: 1280,
      duration: 4,
      supportsStreaming: true,
    });
    const output = await t.toolResult();
    if (!isStoredToolContent(output)) throw new Error('结果不是工具的内容');
    expect(output.parts).toEqual([
      { type: 'text', text: `已发送 1 个文件：\n1. 视频 tall.mp4（MP4，${t.tall.length} B）` },
    ]);
    const sent = (output.ui as SentFilesUi).groups[0]!.files[0]!;
    expect(sent).toMatchObject({ width: 720, height: 1280, duration: 4 });
    expect(sent).not.toHaveProperty('file');
  });

  it('Telegram 拒收一组、连不上一组：结果里各写原因（「发送失败（Telegram 返回 400）」「发送失败：网络错误」）', async () => {
    let site = '';
    const model = scripted(
      [
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'send_file',
          get input() {
            return JSON.stringify({ urls: [`${site}/cat.png`, `${site}/b.pdf`] });
          },
        } as StreamPart,
        finish('tool-calls'),
      ],
      [...text('没发成。'), finish()],
    );
    const t = await setup(model);
    site = t.site.origin;
    t.api.failFileSends({ status: 400, description: 'Bad Request: wrong file' }, 'drop');

    t.api.push({ chat: group, from: alice, text: 'nori 发一下' });
    await waitUntil(() => t.api.delivered.some((item) => item.text === '没发成。'));

    expect(await t.toolResult()).toEqual({
      error: [
        '未发送任何文件：',
        `1. ${site}/cat.png：发送失败（Telegram 返回 400）`,
        `2. ${site}/b.pdf：发送失败：网络错误`,
      ].join('\n'),
    });
  });
});
