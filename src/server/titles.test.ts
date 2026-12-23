import { afterEach, describe, expect, it } from 'vitest';
import type { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import {
  defineTool,
  installTools,
  type GistSettings,
  type InstalledTool,
  type Message,
} from '../core/index.js';
import { testPrompts } from '../core/test-prompts.js';
import { createGistQueue, type GistQueue } from './gists/queue.js';
import { discardMarker } from './monitors/rules.js';
import {
  answer,
  finish,
  gate,
  openPanel,
  pngBytes,
  readAll,
  recordingLogger,
  scripted,
  testService,
  text,
  toolCall,
  waitUntil,
} from './test-kit.js';
import { createTitles } from './titles.js';
import type { ConversationRow, ConversationsResponse, UploadResponse } from './types.js';

// 标题：什么时候生成、给模型的对话里有什么、试几次、退出时中止

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 起一个服务，照核心服务的接法接上标题的生成。回复和标题各用一个模型，两边的请求分开数 */
async function setup({
  replies,
  titles: titleModel,
  settings = () => ({ model: titleModel, maxRetries: 0 }),
  queue = createGistQueue(),
  ...options
}: {
  replies: MockLanguageModelV4;
  titles: MockLanguageModelV4;
  settings?: () => GistSettings;
  queue?: GistQueue;
  tools?: readonly InstalledTool[];
}) {
  const service = await testService({ model: replies, ...options });
  const { logger, entries } = recordingLogger();
  const titles = createTitles({
    storage: service.observed,
    webState: service.webState,
    prompts: testPrompts('你是测试助手'),
    settings,
    queue,
    logger,
    notify: service.relay.onChange,
  });
  service.sessions!.onReply(titles.replyListener);
  cleanups.push(() => Promise.all([service.sessions!.close(0, 300), titles.close()]));

  /** 发一条消息，把回复读完；返回会话 id */
  async function chat(body: Record<string, unknown>): Promise<string> {
    const response = await service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    await response.text();
    return response.headers.get('x-conversation-id')!;
  }
  return {
    ...service,
    titles,
    /** 生成标题时记的日志 */
    entries,
    chat,
    /** 会话列表里这个会话的标题 */
    async listed(id: string): Promise<string | undefined> {
      const response = await service.request('/api/conversations');
      const { conversations } = (await response.json()) as ConversationsResponse;
      return conversations.find((row) => row.id === id)?.title;
    },
    /** 第 index 次生成标题的请求里的那段对话 */
    dialogue: (index: number) =>
      titleModel.doStreamCalls[index]!.prompt.flatMap(({ role, content }) =>
        role === 'user'
          ? content.map((part) => (part.type === 'text' ? part.text : part.type))
          : [],
      ).join(''),
    /** 等第 count 次生成做完：发过这么多次请求，还能试的次数变了 */
    async tried(id: string, count: number, left: number) {
      await waitUntil(
        () => titleModel.doStreamCalls.length === count && service.webState.titleTries(id) === left,
      );
    },
    requests: () => titleModel.doStreamCalls.length,
  };
}

describe('生成标题', () => {
  it.each([
    ['网页', {}],
    ['CLI', { platform: 'cli', author: 'Bob' }],
  ])(
    '%s会话：第一次回复完成以后生成，回复不等它；换掉第一句，那一行推给面板；之后的回复不再生成',
    async (_, who) => {
      const hold = gate();
      const s = await setup({
        replies: scripted(answer('带一把', '折叠伞'), answer('不客气')),
        titles: scripted([{ gate: hold.promise }, ...answer('北京周末天气')]),
      });
      const panel = await openPanel(s.request, (cleanup) => cleanups.push(cleanup));
      const id = await s.chat({ ...who, text: '周末去北京，要不要带伞' });

      // 回复已经读完了，标题还没好
      await waitUntil(() => s.requests() === 1);
      expect(await s.listed(id)).toBe('周末去北京，要不要带伞');
      hold.open();
      await waitUntil(() =>
        panel
          .of<ConversationRow>('conversation')
          .some((row) => row.id === id && row.title === '北京周末天气'),
      );
      expect(await s.listed(id)).toBe('北京周末天气');
      expect(s.dialogue(0)).toBe('用户：周末去北京，要不要带伞\n\n助手：带一把折叠伞');

      await s.chat({ ...who, conversationId: id, text: '谢谢' });
      expect(s.requests()).toBe(1);
      expect(await s.listed(id)).toBe('北京周末天气');
    },
  );

  it('没有主题、生成失败都留着第一句，下一次回复后连同前面的再试；合计三次以后不再试', async () => {
    const s = await setup({
      replies: scripted(answer('你好呀'), answer('在的'), answer('嗯'), answer('哦')),
      titles: scripted(answer('无'), new Error('模型服务出错'), answer('无')),
    });
    const id = await s.chat({ text: '你好' });
    await s.tried(id, 1, 2);
    await s.chat({ conversationId: id, text: '在吗' });
    await s.tried(id, 2, 1);
    expect(s.dialogue(1)).toBe('用户：你好\n\n助手：你好呀\n\n用户：在吗\n\n助手：在的');
    await s.chat({ conversationId: id, text: '嗯嗯' });
    await s.tried(id, 3, 0);
    await s.chat({ conversationId: id, text: '周末去北京，要不要带伞' });

    expect(s.requests()).toBe(3);
    expect(await s.listed(id)).toBe('你好');
  });

  it('出错、中止、丢掉的回复不算；事件和没说完的回复不进对话，图片写「[图片]」，各步的正文接起来', async () => {
    const look = defineTool({
      name: 'look',
      description: '看一眼',
      input: z.object({}),
      execute: () => '有一只猫',
    });
    const s = await setup({
      tools: installTools([look], {}).tools,
      replies: scripted(
        new Error('模型服务出错'),
        [...text('t', ['说到一半']), { gate: gate().promise }, finish()],
        answer(discardMarker),
        [...text('a', ['我看看']), ...toolCall('look', {}, 'c1'), finish('tool-calls')],
        answer('是一只猫'),
      ),
      titles: scripted(answer('猫的照片')),
    });
    // 出错
    const id = await s.chat({ text: '在吗' });
    // 说到一半被中止
    const stopped = s.chat({ conversationId: id, text: '讲个故事' });
    await waitUntil(() => s.live.snapshot().replies[0]?.parts.length === 1);
    await s.request(`/api/chat/${id}/abort`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    await stopped;
    // 任务触发的、她决定不说的
    const conversation = await s.sessions!.open(id);
    await conversation.append({
      event: { type: 'task', taskId: 1, ref: 'a3f9c2' },
      text: '任务到点：看看有没有货',
    });
    const task = { id: 1, ref: '#a3f9c2', action: '看看有没有货', decide: true as const };
    await readAll(conversation.reply({ tasks: [task] }));
    expect(s.webState.titleTries(id)).toBe(3);

    const uploaded = await s.request('/api/files', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: pngBytes(8, 6),
    });
    const { url } = (await uploaded.json()) as UploadResponse;
    await s.chat({ conversationId: id, text: '这是什么', files: [url, url] });
    await s.tried(id, 1, 0);

    expect(s.dialogue(0)).toBe(
      '用户：在吗\n\n用户：讲个故事\n\n用户：这是什么\n[图片]\n[图片]\n\n助手：我看看\n是一只猫',
    );
    expect(await s.listed(id)).toBe('猫的照片');
  });

  it('对话取到这次回复为止的最近 20 条，每条最多取前 1000 个字；回复途中排队的消息在它后面，不算；同时只生成一个', async () => {
    const hold = gate();
    const s = await setup({
      replies: scripted(
        [...text('t', ['回复']), { gate: hold.promise }, finish()],
        answer('补的回复'),
        answer('再回复'),
      ),
      titles: scripted([{ gate: gate().promise }]),
    });
    const id = await s.storage.createConversation({ platform: 'web' });
    s.webState.setTitle(id, '临时的');
    const store = await s.storage.openConversation(id);
    // 表情是两个码元，按码点数正好 1000 个；第 10 条多一个字
    const full = '😀'.repeat(1000);
    const long: Record<number, string> = { 9: full, 10: `${full}多` };
    for (let n = 1; n <= 25; n++) {
      const message: Message = {
        id: `m${n}`,
        role: 'user',
        metadata: { createdAt: new Date().toISOString(), author: { name: 'Alice' } },
        parts: [{ type: 'text', text: long[n] ?? `第 ${n} 句` }],
      };
      await store.add(message);
    }
    const first = s.chat({ conversationId: id, text: '最后一句' });
    await waitUntil(() => s.live.snapshot().replies[0]?.parts.length === 1);
    const queued = s.chat({ conversationId: id, text: '排队的' });
    await waitUntil(async () => (await store.last())?.seq === 28);
    hold.open();
    await Promise.all([first, queued]);
    await waitUntil(() => s.requests() === 1);

    const lines = s.dialogue(0).split('\n\n');
    expect(lines).toHaveLength(20);
    expect(lines.slice(0, 3)).toEqual(['用户：第 8 句', `用户：${full}`, `用户：${full}…`]);
    expect(lines.slice(-2)).toEqual(['用户：最后一句', '助手：回复']);
    // 之后的两次回复完成时，第一次生成还在进行：不另外生成
    await s.chat({ conversationId: id, text: '再说一句' });
    expect(s.requests()).toBe(1);
  });

  it('没有记过标题的会话不生成：Telegram 的，早期建的 CLI 会话', async () => {
    const s = await setup({
      replies: scripted(answer('在'), answer('在'), answer('在')),
      titles: scripted(answer('标题')),
    });
    const group = await s.storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1001',
      title: '读书会',
    });
    const conversation = await s.sessions!.open(group);
    await conversation.append({ author: { name: 'Alice' }, text: '下周读什么' });
    await readAll(conversation.reply());
    const old = await s.storage.createConversation({ platform: 'cli' });
    await s.chat({ platform: 'cli', author: 'Bob', conversationId: old, text: '下周读什么' });
    expect(await s.listed(group)).toBe('读书会');
    expect(await s.listed(old)).toBeUndefined();

    // 新建的照常生成，一共只有这一次
    const id = await s.chat({ text: '下周读什么' });
    await s.tried(id, 1, 0);
  });

  it('任务和 worker 的概括排着队时，插在它们前面', async () => {
    const queue = createGistQueue();
    const hold = gate();
    const order: string[] = [];
    const others = ['一', '二', '三'].map((name) =>
      queue(async () => {
        order.push(name);
        await hold.promise;
      }),
    );
    let queued = false;
    const s = await setup({
      replies: scripted(answer('带一把')),
      titles: scripted(answer('北京周末天气')),
      queue: (run, options) => {
        queued = true;
        return queue(() => {
          order.push('会话标题');
          return run();
        }, options);
      },
    });
    const id = await s.chat({ text: '周末去北京，要不要带伞' });
    await waitUntil(() => queued);
    // 同时最多两个
    expect(order).toEqual(['一', '二']);
    hold.open();
    await Promise.all(others);
    expect(order).toEqual(['一', '二', '会话标题', '三']);
    await s.tried(id, 1, 0);
  });

  it('取设置出错：只记日志，回复照常，标题留着第一句', async () => {
    const s = await setup({
      replies: scripted(answer('带一把')),
      titles: scripted(),
      settings: () => {
        throw new Error('设置有误');
      },
    });
    const id = await s.chat({ text: '周末去北京，要不要带伞' });
    await waitUntil(() => s.entries.some(({ msg }) => msg === 'title.failed'));
    expect(s.entries.map(({ fields }) => fields)).toEqual([
      { conversationId: id, error: 'Error: 设置有误' },
    ]);
    expect(await s.listed(id)).toBe('周末去北京，要不要带伞');
  });

  it('退出时中止进行中的，等它收尾；不算试过一次，标题不变，之后完成的回复不再生成', async () => {
    const s = await setup({
      replies: scripted(answer('你好'), answer('在')),
      titles: scripted([{ gate: gate().promise }], answer('不该有的')),
    });
    const id = await s.chat({ text: '周末去北京' });
    await waitUntil(() => s.requests() === 1);
    await s.titles.close();
    expect((await (await s.storage.openConversation(id)).calls()).at(-1)).toMatchObject({
      purpose: 'title',
      outcome: 'aborted',
    });

    await s.chat({ conversationId: id, text: '在吗' });
    expect(s.requests()).toBe(1);
    expect(s.webState.titleTries(id)).toBe(3);
    expect(await s.listed(id)).toBe('周末去北京');
  });
});
