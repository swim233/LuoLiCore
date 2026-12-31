import { afterEach, describe, expect, it } from 'vitest';
import type { MockLanguageModelV4 } from 'ai/test';
import type { Message } from '../core/index.js';
import {
  answer,
  finish,
  gate,
  openPanel,
  scripted,
  testService,
  text,
  waitUntil,
} from './test-kit.js';
import type { ConversationRow, ConversationsResponse } from './types.js';

// 标题：什么时候生成、给模型的对话里有什么、试几次

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 起一个服务。回复和标题各用一个模型，两边的请求分开数 */
async function setup({
  replies,
  titles: titleModel,
}: {
  replies: MockLanguageModelV4;
  titles: MockLanguageModelV4;
}) {
  const service = await testService({ model: replies, titles: titleModel });
  cleanups.push(() => {
    const sessionsClosed = service.sessions!.close(0, 300);
    return Promise.all([sessionsClosed, service.components.drain(sessionsClosed)]);
  });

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
  it('网页会话：第一次回复完成以后生成，回复不等它；换掉第一句，那一行推给面板；之后的回复不再生成', async () => {
    const hold = gate();
    const s = await setup({
      replies: scripted(answer('带一把', '折叠伞'), answer('不客气')),
      titles: scripted([{ gate: hold.promise }, ...answer('北京周末天气')]),
    });
    const panel = await openPanel(s.request, (cleanup) => cleanups.push(cleanup));
    const id = await s.chat({ text: '周末去北京，要不要带伞' });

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

    await s.chat({ conversationId: id, text: '谢谢' });
    expect(s.requests()).toBe(1);
    expect(await s.listed(id)).toBe('北京周末天气');
  });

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

  it('退出时正在生成：和会话管理一起停，中止并等它收完；不算试过一次，之后完成的回复不再生成', async () => {
    const s = await setup({
      replies: scripted(answer('带一把'), answer('不客气')),
      titles: scripted([{ gate: gate().promise }]),
    });
    const id = await s.chat({ text: '周末去北京，要不要带伞' });
    await waitUntil(() => s.requests() === 1);
    const left = s.webState.titleTries(id);

    await s.components.drain(Promise.resolve());
    // 收完了：不再有往 web.db 里写的
    expect(s.entries.filter(({ msg }) => msg === 'title.end').map(({ fields }) => fields)).toEqual([
      expect.objectContaining({ conversationId: id, outcome: 'aborted' }),
    ]);
    expect(s.webState.titleTries(id)).toBe(left);
    expect(await s.listed(id)).toBe('周末去北京，要不要带伞');

    await s.chat({ conversationId: id, text: '谢谢' });
    expect(s.requests()).toBe(1);
  });
});
