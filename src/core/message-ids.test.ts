import { describe, expect, it } from 'vitest';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createConversation, type PromptSource, type ReplyTarget } from './index.js';
import { createMemoryStore } from './storage/memory.js';
import { answer, fixedSettings, readAll } from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 用户消息带平台上的编号（设置里的 messageIds）：标签的 id、reply_id，和格式说明里讲它们的两行。没打开时请求逐字节不变

const alice = { id: 'u-alice', name: 'Alice' };
const lines = [
  '- id：消息的编号，仅供操作消息的工具使用。',
  '- reply_id：被回复的消息的编号，含义同 id；被回复的消息来自别的聊天时没有。',
].join('\n');

/** 各种消息都说一遍，回复一次，写一次摘要，给出发给模型的各次请求 */
async function requests({
  messageIds,
  messageFormat,
}: {
  messageIds?: boolean;
  messageFormat?: string;
}) {
  const model = new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: answer('好的') }) }),
  });
  const files = testPrompts('人设');
  const prompts: PromptSource = {
    load: async () => ({ ...(await files.load()), ...(messageFormat ? { messageFormat } : {}) }),
  };
  const conversation = createConversation({
    settings: fixedSettings({
      model,
      // 下面的时间是写死的，离此刻再久也不切段
      segments: { idleMs: Infinity },
      ...(messageIds === undefined ? {} : { messageIds }),
    }),
    prompts,
    store: createMemoryStore({ title: '读书会' }),
  });
  const say = (text: string, platformMessageId?: string, replyTo?: ReplyTarget) =>
    conversation.append({
      author: alice,
      text,
      createdAt: '2026-12-24T11:15:00.000Z',
      ...(platformMessageId === undefined ? {} : { platformMessageId }),
      ...(replyTo ? { replyTo } : {}),
    });
  await say('甲', '1024');
  await say('没有编号的');
  await say('乙', '1025', { name: 'Bob', text: '在吗', platformMessageId: '1000' });
  await say('丙', '1026', { name: 'Nori', assistant: true, platformMessageId: '1001' });
  await say('丁', '1027', { name: '别的群', external: true });
  await conversation.append({ event: { type: 'plugin', plugin: 'helper' }, text: '事件' });
  await readAll(conversation.reply());
  await conversation.compact({ by: alice });
  await conversation.close();
  return model.doStreamCalls.map(({ prompt, tools }) => JSON.stringify({ prompt, tools }));
}

/** 请求里各个标签的开头（到第一个别的属性为止） */
const heads = (request: string) =>
  request.replaceAll('\\"', '"').match(/<(message|event) [^>]*>/g)!;

describe('消息的编号', () => {
  it('没有打开：回复、摘要的请求都不带，关着和没给逐字节相同', async () => {
    const without = await requests({});
    expect(await requests({ messageIds: false })).toEqual(without);
    expect(without).toHaveLength(2);
    expect(without.join()).not.toMatch(/ id=|reply_id/);
  });

  it('打开：只多了标签的 id、reply_id 和格式说明的两行，别的一字不差；摘要的请求同一份', async () => {
    const [without, withIds] = [await requests({}), await requests({ messageIds: true })];
    for (const [at, request] of withIds.entries()) {
      expect(heads(request).map((tag) => tag.match(/ (reply_)?id="\d+"/g))).toEqual([
        [' id="1024"'],
        null,
        [' id="1025"', ' reply_id="1000"'],
        [' id="1026"', ' reply_id="1001"'],
        [' id="1027"'],
        null,
      ]);
      expect(heads(request)[2]).toMatch(/^<message id="1025" from=.* reply_id="1000" reply_to=/);
      const escaped = JSON.stringify(`\n${lines}`).slice(1, -1);
      expect(request.split(escaped)).toHaveLength(2);
      expect(request.replace(escaped, '').replace(/ (reply_)?id=\\"\d+\\"/g, '')).toBe(without[at]);
    }
  });

  it('两行接在讲 reply_external 的那一行后面；用户改过、找不到那一行时接在这一节最后', async () => {
    const format = '假的格式说明：\n- reply_external：甲。\n末尾一句。';
    const [found] = await requests({ messageIds: true, messageFormat: format });
    expect(found).toContain(
      JSON.stringify(`- reply_external：甲。\n${lines}\n末尾一句。`).slice(1, -1),
    );
    const changed = '改过的格式说明，没有那一行。';
    const [last] = await requests({ messageIds: true, messageFormat: changed });
    expect(last).toContain(JSON.stringify(`${changed}\n${lines}\n`).slice(1, -1));
  });
});
