import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatChunk } from '../server/types.js';
import { StreamBroken } from './chat-stream.js';
import { printReply } from './print-reply.js';
import { captureOutput } from './test-kit.js';

/** stdout 与 stderr 按写入先后合成一份，stderr 的行加 [err] 前缀 */
const output = captureOutput();
beforeEach(() => {
  Object.defineProperty(process.stderr, 'columns', { value: 60, configurable: true });
});

/** 服务的流读出来的段；broken 时读完这些段后像连接断了一样抛错（同 readChatStream 的抛法） */
async function* streamOf(
  chunks: ChatChunk[],
  { broken = false }: { broken?: boolean } = {},
): AsyncGenerator<ChatChunk> {
  for (const chunk of chunks) yield chunk;
  if (broken) throw new StreamBroken(new Error('连接断了'));
}

const textChunks = (text: string): ChatChunk[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
];

describe('CLI 打印工具调用', () => {
  it('调用、结果各一行：先把停在行中间的正文换行，下一步的正文从新的一行开始', async () => {
    const result = await printReply(
      streamOf([
        { type: 'start' },
        { type: 'start-step' },
        ...textChunks('我查一下'),
        { type: 'tool-input-start', toolCallId: 'c1', toolName: 'search' },
        {
          type: 'tool-input-available',
          toolCallId: 'c1',
          toolName: 'search',
          input: { q: '天气\n上海' },
        },
        { type: 'tool-output-available', toolCallId: 'c1', output: { temp: 21 } },
        { type: 'tool-input-available', toolCallId: 'c2', toolName: 'echo', input: {} },
        { type: 'tool-output-available', toolCallId: 'c2', output: '多行\n结果' },
        { type: 'finish-step' },
        { type: 'start-step' },
        ...textChunks('21 度'),
        { type: 'finish-step' },
        { type: 'finish' },
      ]),
    );

    expect(result).toEqual({ status: 'completed', usage: undefined });
    expect(output.join('')).toBe(
      [
        '我查一下',
        '[err]调用工具 search {"q":"天气\\n上海"}',
        '[err]工具结果 search {"temp":21}',
        '[err]调用工具 echo {}',
        '[err]工具结果 echo 多行 结果',
        '21 度',
        '',
      ].join('\n'),
    );
  });
});

describe('CLI 读服务的流：结果', () => {
  it('流断了：先把停在行中间的正文换行，返回 broken；没有结尾的段就结束了：ended', async () => {
    const broken = await printReply(
      streamOf([{ type: 'start' }, ...textChunks('说到一半')], { broken: true }),
    );
    expect(broken).toEqual({ status: 'broken' });
    expect(output).toEqual(['说到一半', '\n']);
    expect(await printReply(streamOf([{ type: 'start' }]))).toEqual({ status: 'ended' });
  });

  it('读流以外的错（CLI 自己代码里的）照常抛出，不当成流断了；抛出之前先把停在行中间的正文换行', async () => {
    const printing = printReply(streamOf([{ type: 'start' }, ...textChunks('好')]), {
      onStart: () => {
        throw new Error('CLI 自己的错');
      },
    });
    await expect(printing).rejects.toThrow('CLI 自己的错');

    // 服务发来的段样子不对（重试的段没有 data），出错时正文停在行中间
    output.length = 0;
    const malformed = { type: 'data-retry' } as unknown as ChatChunk;
    await expect(
      printReply(streamOf([{ type: 'start' }, ...textChunks('说到一半'), malformed])),
    ).rejects.toThrow(TypeError);
    expect(output).toEqual(['说到一半', '\n']);
  });
});
