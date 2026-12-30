import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { type MessageChunk } from '../../core/index.js';
import { parseServerConfig } from '../config.js';
import { readSettingsFile } from '../settings/file.js';
import { testService } from '../test-kit.js';
import { memoryLimits } from './rules.js';

// 记忆的三个工具、两道上限、留底（ADR-0019），切段时整理记忆（ADR-0026）：经真的服务装配（testService，接法同 main.ts）、
// mock 模型、内存存储。编号用 testRefs：记忆的第 n 条是 b 加 5 位的 n（全部会话一起数）

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type Item = StreamPart | { gate: Promise<void> };

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
};
const finish = (reason: 'stop' | 'tool-calls' = 'stop'): StreamPart => ({
  type: 'finish',
  finishReason: { unified: reason, raw: undefined },
  usage,
});
const answer = (text: string): Item[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish(),
];

let callIds = 0;
/** 这一步调几个工具（同一步里的调用并发执行） */
const calls = (...list: Array<[name: string, input: unknown]>): Item[] => [
  ...list.map(([toolName, input]): Item => ({
    type: 'tool-call',
    toolCallId: `call-${++callIds}`,
    toolName,
    input: JSON.stringify(input),
  })),
  finish('tool-calls'),
];
const add = (content: string) => calls(['add_memory', { content }]);
const update = (memory: string, content: string) => calls(['update_memory', { memory, content }]);
const remove = (...memories: string[]) => calls(['delete_memory', { memories }]);

/** 依次回应每次请求；gate 处停住，等它放行 */
function scripted(...steps: Item[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[index++];
      if (step === undefined) throw new Error('mock 模型没有更多脚本');
      const items = [...step];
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

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

/** 这次回复里每个工具调用的结果（按调用的先后）：成功是结果的文字，出错是 { error } */
function resultsOf(chunks: MessageChunk[]): Array<unknown> {
  const order: string[] = [];
  const results = new Map<string, unknown>();
  for (const chunk of chunks) {
    if (chunk.type === 'tool-input-available') order.push(chunk.toolCallId);
    if (chunk.type === 'tool-output-available') results.set(chunk.toolCallId, chunk.output);
    if (chunk.type === 'tool-output-error') {
      results.set(chunk.toolCallId, { error: chunk.errorText });
    }
  }
  return order.map((id) => results.get(id));
}

/** 第 index 次请求的最后一条消息的文字（记忆那一块在这里） */
const lastTextOf = (model: MockLanguageModelV4, index: number) =>
  JSON.stringify(model.doStreamCalls[index]?.prompt.at(-1)?.content);

const alice = { id: 'u-alice', name: 'Alice' };

const dirs: string[] = [];
const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * 照服务的装配：设置文件在临时目录里，会话的回复类设置经设置来源从当前的设置取；记忆的三个工具接在最后。
 * 建好一个网页会话
 */
async function setup(model: MockLanguageModelV4) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-memories-'));
  dirs.push(dir);
  const path = join(dir, 'settings.json');
  const parsed = parseServerConfig(
    {
      LUOLI_BASE_URL: 'https://api.example.com/v1',
      LUOLI_MODEL: 'some-model',
      LUOLI_SETTINGS_FILE: path,
    },
    { systemUser: () => 'alice', file: readSettingsFile(path) },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const service = await testService({
    model,
    memoryTools: true,
    settings: { current: parsed.settings },
  });
  cleanups.push(() => service.sessions!.close(0, 300));
  const conversationId = await service.observed.createConversation({ platform: 'web' });
  /** 一轮：写一条消息，回复一次，读完 */
  async function round(text: string) {
    const conversation = await service.sessions!.open(conversationId);
    await conversation.append({ author: alice, text });
    return readAll(conversation.reply());
  }
  /** 一轮，返回这次回复里各个工具调用的结果 */
  const results = async (text: string) => resultsOf(await round(text));
  const memories = (id = conversationId) => service.storage.listMemories(id);
  const contents = async (id = conversationId) =>
    (await memories(id)).map((memory) => [memory.ref, memory.content]);
  /** 直接往存储里写几条（面板写的样子），返回编号（不带 #） */
  const seed = async (count: number, id = conversationId, prefix = '记忆') => {
    const refs: string[] = [];
    for (let i = 1; i <= count; i++) {
      refs.push(
        (
          await service.storage.addMemory({
            conversationId: id,
            content: `${prefix}${i}`,
            by: 'panel',
          })
        ).ref,
      );
    }
    return refs;
  };
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  return {
    service,
    conversationId,
    round,
    results,
    memories,
    contents,
    seed,
    logs,
  };
}

describe('新增、更新、删除', () => {
  it('新增：结果是编号；整理内容（首尾空白、中间的换行等压成一个空格）；下一次回复的请求末尾带上它', async () => {
    const model = scripted(
      add('  小明（uid 5123）\n\n希望被称为\t「明哥」  '),
      answer('记下了'),
      answer('好'),
    );
    const { results, contents, logs, conversationId } = await setup(model);

    expect(await results('记一下')).toEqual(['已新增记忆 #b00001。']);
    expect(await contents()).toEqual([['b00001', '小明（uid 5123） 希望被称为 「明哥」']]);
    // 这次回复里没有（开始时还没有记忆），下一次的末尾有
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).not.toContain('<memory>');
    await results('再说一句');
    expect(lastTextOf(model, 2)).toContain('#b00001（');
    expect(lastTextOf(model, 2)).toContain('）小明（uid 5123） 希望被称为 「明哥」');
    expect(logs('memory.added')).toEqual([
      {
        level: 'info',
        msg: 'memory.added',
        fields: { conversationId, by: 'assistant', count: 1, replyId: expect.any(String) },
      },
    ]);
  });

  it('更新：整条替换，留底一条；和自己原来的内容相同不算错，照常更新、算一次改动', async () => {
    const model = scripted(
      update('#b00001', '小明喜欢猫'),
      update('B00001', '小明喜欢猫'),
      answer('改好了'),
    );
    const { seed, results, contents, service, conversationId, logs } = await setup(model);
    await seed(1, conversationId, '小明喜欢狗');

    expect(await results('改一下')).toEqual(['已更新记忆 #b00001。', '已更新记忆 #b00001。']);
    expect(await contents()).toEqual([['b00001', '小明喜欢猫']]);
    const [memory] = await service.storage.listMemories(conversationId);
    expect(memory).toMatchObject({ createdBy: 'panel', updatedBy: 'assistant' });
    // 留底：由新到旧，第一次更新之前是写进去时的「小明喜欢狗1」
    const backups = await service.storage.listMemoryBackups(conversationId);
    expect(backups.map((backup) => [backup.kind, backup.memory.content])).toEqual([
      ['update', '小明喜欢猫'],
      ['update', '小明喜欢狗1'],
    ]);
    expect(logs('memory.updated').map((entry) => entry.fields.count)).toEqual([1, 1]);
  });

  it('删除：几条一起删，结果按记忆的先后；每条留底；新增不留底', async () => {
    const model = scripted(add('新的一条'), remove('#b00003', '#b00001'), answer('删掉了'));
    const { seed, results, contents, service, conversationId, logs } = await setup(model);
    await seed(2);

    expect(await results('删掉')).toEqual([
      '已新增记忆 #b00003。',
      '已删除 2 条记忆：\n- #b00001：记忆1\n- #b00003：新的一条',
    ]);
    expect(await contents()).toEqual([['b00002', '记忆2']]);
    const backups = await service.storage.listMemoryBackups(conversationId);
    expect(backups.map((backup) => [backup.kind, backup.memory.ref]).sort()).toEqual([
      ['delete', 'b00001'],
      ['delete', 'b00003'],
    ]);
    expect(logs('memory.deleted').map((entry) => entry.fields)).toEqual([
      { conversationId, by: 'assistant', count: 2, replyId: expect.any(String) },
    ]);
    // 日志不带内容和编号
    expect(JSON.stringify(service.entries)).not.toContain('新的一条');
  });

  it('删除：全有或全无；重复的编号算一个（带不带 #、大小写）', async () => {
    const model = scripted(
      remove('#b00001', '#b00009'),
      remove('#b00002', 'B00002', 'b00002'),
      answer('好'),
    );
    const { seed, results, contents } = await setup(model);
    await seed(2);

    expect(await results('删')).toEqual([
      { error: '此会话没有记忆 #b00009，未删除任何记忆' },
      '已删除 1 条记忆：\n- #b00002：记忆2',
    ]);
    expect(await contents()).toEqual([['b00001', '记忆1']]);
  });
});

describe('报错', () => {
  it('内容是空的、超过 200 字（按码点数，含表情、生僻字）；200 字整好可以', async () => {
    const long = '😀'.repeat(100) + '𠀀'.repeat(100);
    const model = scripted(
      add(' \n\t '),
      add(`${long}啊`),
      add(`  ${'𠀀'.repeat(230)}\n  ${'字'.repeat(5)}`),
      add(long),
      answer('好'),
    );
    const { results, contents } = await setup(model);

    expect(await results('记')).toEqual([
      { error: '记忆内容不能为空' },
      { error: '记忆内容超过 200 字（当前 201 字），请缩短' },
      { error: '记忆内容超过 200 字（当前 236 字），请缩短' },
      '已新增记忆 #b00001。',
    ]);
    expect(await contents()).toEqual([['b00001', long]]);
  });

  it('内容相同：新增撞上已有的；更新撞上别的一条；都指出是哪一条', async () => {
    const model = scripted(add('记忆2'), add('  记忆2 '), update('#b00001', '记忆2'), answer('好'));
    const { seed, results, contents } = await setup(model);
    await seed(2);

    expect(await results('记')).toEqual([
      { error: '已有内容相同的记忆 #b00002' },
      { error: '已有内容相同的记忆 #b00002' },
      { error: '已有内容相同的记忆 #b00002' },
    ]);
    expect(await contents()).toEqual([
      ['b00001', '记忆1'],
      ['b00002', '记忆2'],
    ]);
  });

  it('满了：已有 100 条时新增报错；更新、删除照常', async () => {
    const model = scripted(add('第 101 条'), update('#b00100', '改过'), answer('好'));
    const { seed, results, memories } = await setup(model);
    await seed(memoryLimits.perConversation);

    expect(await results('记')).toEqual([
      { error: '此会话的记忆已达上限（100 条），请先删除或合并几条' },
      '已更新记忆 #b00100。',
    ]);
    expect(await memories()).toHaveLength(100);
  });

  it('两个会话的记忆互不相通：在甲会话里填乙会话的编号是「没有这一条」', async () => {
    const model = scripted(update('#b00001', '改'), remove('#b00001'), answer('好'));
    const { seed, results, service, contents } = await setup(model);
    const other = await service.observed.createConversation({ platform: 'web' });
    await seed(1, other);

    expect(await results('改')).toEqual([
      { error: '此会话没有记忆 #b00001' },
      { error: '此会话没有记忆 #b00001，未删除任何记忆' },
    ]);
    expect(await contents(other)).toEqual([['b00001', '记忆1']]);
  });
});

describe('一次回复最多改动 10 条', () => {
  it('跨几步累计，删除按条数算；会超的那一次整个不执行、之前的不撤回；失败的不计数；下一次回复重新数', async () => {
    const model = scripted(
      // 3 条
      remove('#b00001', '#b00002', '#b00003'),
      // 失败的不计数
      add(''),
      update('#b00099', '不存在'),
      // 4 条，共 7
      calls(
        ['add_memory', { content: '新1' }],
        ['add_memory', { content: '新2' }],
        ['add_memory', { content: '新3' }],
        ['update_memory', { memory: '#b00004', content: '改4' }],
      ),
      // 会到 11：整个不删
      remove('#b00005', '#b00006', '#b00007', '#b00008'),
      // 3 条，正好 10
      remove('#b00005', '#b00006', '#b00007'),
      // 第 11 条：新增、更新、删除都不行
      add('新4'),
      update('#b00004', '再改'),
      remove('#b00008'),
      answer('好'),
      // 下一次回复重新数
      add('下一次'),
      answer('好'),
    );
    const { seed, results, contents } = await setup(model);
    await seed(8);
    const limit = { error: '本次回复对记忆的改动已达上限（10 条）' };

    const first = await results('整理一下');
    expect(first[0]).toMatch(/^已删除 3 条记忆：/);
    expect(first.slice(1, 3)).toEqual([
      { error: '记忆内容不能为空' },
      { error: '此会话没有记忆 #b00099' },
    ]);
    expect(first.slice(3, 7).every((result) => typeof result === 'string')).toBe(true);
    expect(first[7]).toEqual(limit);
    expect(first[8]).toMatch(/^已删除 3 条记忆：/);
    expect(first.slice(9)).toEqual([limit, limit, limit]);
    expect((await contents()).map(([, content]) => content)).toEqual([
      '改4',
      '记忆8',
      '新1',
      '新2',
      '新3',
    ]);

    expect(await results('再记一条')).toEqual(['已新增记忆 #b00012。']);
  });
});

describe('日期和星期的核对（洛璃的新增、更新）', () => {
  // 2026-12-05 是周六，2026-12-06 是周日，2026-12-08 是周二
  it('对不上时以错误结束：列出每一对，日期照原样、星期照她写的词；什么都不写、不留底、不计入 10 条', async () => {
    const nineAdds = Array.from({ length: 9 }, (_, i) => [
      'add_memory',
      { content: `新${i}` },
    ]) as Array<[string, unknown]>;
    const model = scripted(
      add('这周六（2026-12-06）读书会'),
      add('2026-12-06 星期六聚餐，周一（2026-12-08）出发'),
      update('#b00001', '读书会改到 2026年12月6日礼拜六'),
      // 上面三次都不算：这次回复还能改 10 条
      calls(...nineAdds),
      add('第十条'),
      answer('好'),
    );
    const { seed, results, contents, service, conversationId } = await setup(model);
    await seed(1);

    const outcome = await results('记一下');
    expect(outcome.slice(0, 3)).toEqual([
      {
        error: '内容中的日期与星期不一致：2026-12-06 是周日，不是周六，请核对后重新填写',
      },
      {
        error:
          '内容中的日期与星期不一致：2026-12-06 是周日，不是星期六；2026-12-08 是周二，不是周一，请核对后重新填写',
      },
      {
        error: '内容中的日期与星期不一致：2026年12月6日 是周日，不是礼拜六，请核对后重新填写',
      },
    ]);
    expect(outcome.slice(3).every((result) => typeof result === 'string')).toBe(true);
    expect(outcome).toHaveLength(13);
    const left = (await contents()).map(([, content]) => content);
    expect(left[0]).toBe('记忆1');
    expect(left).not.toContain('这周六（2026-12-06）读书会');
    expect(left).toContain('第十条');
    expect(await service.storage.listMemoryBackups(conversationId)).toEqual([]);
  });

  it('对得上的、没有成对的照常；面板写同样的内容照收', async () => {
    const model = scripted(
      add('读书会定在 2026-12-05（周六）'),
      update('#b00001', '读书会改到周日（2026/12/6）'),
      add('2026-12-06 之后的周六都不在'),
      answer('好'),
    );
    const { results, contents, service, conversationId } = await setup(model);

    expect(await results('记一下')).toEqual([
      '已新增记忆 #b00001。',
      '已更新记忆 #b00001。',
      '已新增记忆 #b00002。',
    ]);
    const response = await service.request(`/api/conversations/${conversationId}/memories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '这周六（2026-12-06）读书会' }),
    });
    expect(response.status).toBe(200);
    expect(
      await service.memories.panel.update(conversationId, '#b00001', '2026-12-06（周一）'),
    ).toMatchObject({ ok: true });
    expect((await contents()).map(([, content]) => content)).toEqual([
      '2026-12-06（周一）',
      '2026-12-06 之后的周六都不在',
      '这周六（2026-12-06）读书会',
    ]);
  });
});

describe('切段时整理记忆（ADR-0026）', () => {
  /** 第 index 次请求里各个工具结果交给模型的样子（按出现的先后）：成功是文字，出错是 { error } */
  const toolResultsOf = (model: MockLanguageModelV4, index: number): unknown[] =>
    (model.doStreamCalls[index]?.prompt ?? []).flatMap((message): unknown[] => {
      if (message.role !== 'tool') return [];
      return message.content.flatMap((part): unknown[] => {
        if (part.type !== 'tool-result') return [];
        if (part.output.type === 'error-text') return [{ error: part.output.value }];
        return [part.output.type === 'text' ? part.output.value : part.output];
      });
    });

  it('压缩时整理：工具的身份是整理；不受一次回复 10 条的限制；更新、删除留底记着整理；日期和星期照样核对；结果里是改了几条', async () => {
    const adds = Array.from({ length: 12 }, (_, i): [string, unknown] => [
      'add_memory',
      { content: `整理记的第 ${i + 1} 条` },
    ]);
    const model = scripted(
      answer('好的'),
      calls(...adds),
      calls(
        ['update_memory', { memory: '#b00001', content: '记忆1（整理改过）' }],
        ['delete_memory', { memories: ['#b00002'] }],
        ['add_memory', { content: '2026-12-06（周六）聚会' }],
      ),
      answer('完成'),
      answer('摘要'),
    );
    const s = await setup(model);
    await s.seed(2);
    await s.round('早上好');
    const conversation = await s.service.sessions!.open(s.conversationId);

    const done = await conversation.compact({ by: alice });

    expect(done.result === 'compacted' && done.memory).toEqual({
      added: 12,
      updated: 1,
      deleted: 1,
    });
    // 12 条一次都成（不受 10 条的限制）
    expect(toolResultsOf(model, 2)).toHaveLength(12);
    expect(toolResultsOf(model, 2).every((result) => typeof result === 'string')).toBe(true);
    // 日期和星期对不上的照样拒绝，什么都不写
    expect(toolResultsOf(model, 3).at(-1)).toEqual({
      error: '内容中的日期与星期不一致：2026-12-06 是周日，不是周六，请核对后重新填写',
    });
    const memories = await s.memories();
    expect(memories).toHaveLength(13);
    expect(memories[0]).toMatchObject({
      ref: 'b00001',
      content: '记忆1（整理改过）',
      createdBy: 'panel',
      updatedBy: 'curate',
    });
    expect(memories.slice(1).every((memory) => memory.createdBy === 'curate')).toBe(true);
    expect(memories.map((memory) => memory.content)).not.toContain('2026-12-06（周六）聚会');
    const backups = await s.service.storage.listMemoryBackups(s.conversationId);
    expect(backups.map((backup) => [backup.kind, backup.memory.ref, backup.changedBy])).toEqual([
      ['delete', 'b00002', 'curate'],
      ['update', 'b00001', 'curate'],
    ]);
    // 日志：是谁改的是整理
    expect(s.logs('memory.added').every((entry) => entry.fields.by === 'curate')).toBe(true);
    expect(s.logs('memory.added')).toHaveLength(12);
    expect(s.logs('memory_curate.end')).toHaveLength(1);
  });
});
