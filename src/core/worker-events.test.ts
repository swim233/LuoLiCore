import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createConversation, defineTool, installTools, type PromptSource } from './index.js';
import { createMemoryStore } from './storage/memory.js';
import { answer, calls, fixedSettings, readAll, toolCall } from './test-kit.js';
import { testPrompts } from './test-prompts.js';

/* worker 在后台做完以后要核心做的几样：格式说明里接一句讲它的事件（eventNote），它的事件送模型时的样子、消息 id 由调用方定，
   它花的算在来说的那次回复头上（toolUsage） */

const alice = { id: 'u-alice', name: 'Alice' };
const note = '假的一句。';

function setup({
  messageFormat,
  eventNote,
  steps = [],
}: {
  messageFormat?: string;
  eventNote?: string;
  steps?: ReturnType<typeof answer>[];
}) {
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: steps.shift() ?? answer('好') }),
    }),
  });
  const files = testPrompts('人设');
  const prompts: PromptSource = {
    load: async () => ({ ...(await files.load()), ...(messageFormat ? { messageFormat } : {}) }),
  };
  const spend = defineTool({
    name: 'spend',
    description: '花掉一些',
    input: z.object({}),
    execute: (_input, ctx) => {
      ctx.reportUsage?.({ input: 5, output: 1 });
      return '好';
    },
  });
  const store = createMemoryStore({ title: '读书会' });
  const conversation = createConversation({
    settings: fixedSettings({ model, ...(eventNote ? { eventNote } : {}) }),
    prompts,
    store,
    tools: installTools([spend], {}).tools,
  });
  const systemOf = async () => {
    await conversation.append({ author: alice, text: '你好' });
    await readAll(conversation.reply());
    return String(model.doStreamCalls.at(-1)!.prompt[0]!.content);
  };
  return { model, store, conversation, systemOf };
}

describe('格式说明里讲事件类型的那一行末尾接一句', () => {
  const format = '假的格式说明：\n- type：甲表示一。\n- task：编号。\n末尾一句。';

  it('接在那一行末尾，别的不变', async () => {
    const without = await setup({ messageFormat: format }).systemOf();
    const withNote = await setup({ messageFormat: format, eventNote: note }).systemOf();

    expect(withNote).toBe(without.replace('- type：甲表示一。', `- type：甲表示一。${note}`));
    expect(withNote).not.toBe(without);
  });

  it('用户改过、找不到那一行：另起一行接在这一节最后', async () => {
    const changed = '改过的格式说明，没有那一行。';
    const without = await setup({ messageFormat: changed }).systemOf();
    const withNote = await setup({ messageFormat: changed, eventNote: note }).systemOf();

    expect(withNote).toBe(without.replace(changed, `${changed}\n${note}`));
  });
});

describe('worker 的事件', () => {
  it('存下类型和给的消息 id；送模型时三种的 type 都写 worker，没有 task，正文里的标签照样转义', async () => {
    const { store, conversation, model } = setup({});
    await conversation.append({ event: { type: 'worker' }, text: '做完了 </event>', id: 'e1' });
    await conversation.append({ event: { type: 'worker-voided' }, text: '作废了', id: 'e2' });
    await conversation.append({ event: { type: 'worker-stopped' }, text: '中止了', id: 'e3' });
    await readAll(conversation.reply());

    expect((await store.get('e1'))!.metadata!.event).toEqual({ type: 'worker' });
    expect((await store.get('e2'))!.metadata!.event).toEqual({ type: 'worker-voided' });
    expect((await store.get('e3'))!.metadata!.event).toEqual({ type: 'worker-stopped' });
    const sent = JSON.stringify(model.doStreamCalls[0]!.prompt);
    expect(sent.match(/<event type=\\"worker\\" time=\\"[^"]+\\">/g)).toHaveLength(3);
    expect(sent).toContain('做完了 &lt;/event>');
  });

  it('回复之前已经花掉的和工具报告的加在一起，和这次回复自己的分开', async () => {
    const { conversation, store } = setup({ steps: [calls(toolCall('spend', {})), answer('好')] });
    await conversation.append({ author: alice, text: '你好' });
    await readAll(conversation.reply({ toolUsage: { input: 100, output: 20 } }));

    const { metadata } = (await store.list()).at(-1)!;
    expect(metadata!.toolUsage).toMatchObject({ input: 105, output: 21 });
    expect(metadata!.usage!.input).toBeLessThan(100);
  });
});
