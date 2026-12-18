import { describe, expect, it } from 'vitest';
import { chunkHash, chunksOf, chunkTextOf } from './chunks.js';
import type { HistoryRow } from './rows.js';

// 切小段（chunks.ts）：一段里进了表的消息怎么切成块、每块的文字

const minute = 60_000;
let seqs = 0;
/** 别人的一条：第 at 分钟 */
const said = (text: string, at: number | undefined, name = '小明'): HistoryRow => ({
  conversationId: 'c',
  messageId: `m${++seqs}`,
  seq: seqs,
  ...(at === undefined ? {} : { at: at * minute }),
  kind: 'user',
  author: { name, uid: '1' },
  text,
});
const reply = (text: string, at: number): HistoryRow => ({
  ...said(text, at),
  kind: 'assistant',
  author: undefined,
});
const event = (text: string, at: number): HistoryRow => ({
  ...said(text, at),
  kind: 'event',
  author: undefined,
  event: { type: 'task' },
});
/** n 条，每分钟一条，从第 start 分钟起 */
const run = (n: number, start = 0) =>
  Array.from({ length: n }, (_, i) => said(`第${i}条`, start + i));

const ranges = (rows: HistoryRow[]) =>
  chunksOf(rows).map(({ first, last, assistant }) => [first, last, assistant] as const);

describe('切小段', () => {
  it('8 条一窗、每次挪 4 条；不足 8 条的一串是一窗；最后一窗不足 8 条照样算，不和前一窗完全重复', () => {
    for (const [n, expected] of [
      [3, [[0, 2]]],
      [8, [[0, 7]]],
      [
        9,
        [
          [0, 7],
          [4, 8],
        ],
      ],
      [
        12,
        [
          [0, 7],
          [4, 11],
        ],
      ],
      [
        13,
        [
          [0, 7],
          [4, 11],
          [8, 12],
        ],
      ],
      [
        16,
        [
          [0, 7],
          [4, 11],
          [8, 15],
        ],
      ],
    ] as const) {
      seqs = 0;
      const rows = run(n);
      expect(
        ranges(rows).map(([first, last]) => [first - 1, last - 1]),
        `${n} 条`,
      ).toEqual(expected);
    }
  });

  it('相邻两条隔超过 10 分钟断开成两串（正好 10 分钟不断开）；没有时间的不断开', () => {
    seqs = 0;
    const rows = [
      said('一', 0),
      said('二', 10),
      said('三', 21), // 隔 11 分钟：断开
      said('四', undefined),
      said('五', 22),
    ];
    expect(ranges(rows)).toEqual([
      [1, 2, false],
      [3, 5, false],
    ]);
  });

  it('她的回复不进串、单独成块，只取开头 300 字；中间隔着她的回复的两条仍在一串（按两条之间算间隔）', () => {
    seqs = 0;
    const long = '长'.repeat(400);
    const rows = [said('一', 0), reply(long, 1), said('二', 9)];
    const chunks = chunksOf(rows);
    expect(chunks.map(({ first, last, assistant }) => [first, last, assistant])).toEqual([
      [1, 3, false],
      [2, 2, true],
    ]);
    expect(chunks[1]!.text).toBe(`你：${'长'.repeat(300)}`);
    expect(chunks[0]!.text).toBe('小明：一\n小明：二');
  });

  it('一行一条「名字：正文」：别人的显示名、事件写「事件」；正文压空白、截到 300 字（按码点）', () => {
    seqs = 0;
    const rows = [
      said('  第一行\n\n第二行\t 第三行 ', 0, '小红'),
      event('提醒小明交周报', 1),
      said(`${'😂'.repeat(301)}`, 2),
    ];
    expect(chunksOf(rows)[0]!.text).toBe(
      ['小红：第一行 第二行 第三行', '事件：提醒小明交周报', `小明：${'😂'.repeat(300)}`].join(
        '\n',
      ),
    );
  });

  it('块的文字照存着的位置能重算出来，指纹相同', () => {
    seqs = 0;
    const rows = [...run(5), reply('好的', 5), ...run(7, 6)];
    for (const chunk of chunksOf(rows)) {
      const inside = rows.filter((row) => row.seq >= chunk.first && row.seq <= chunk.last);
      const text = chunkTextOf(inside, chunk.assistant);
      expect(text).toBe(chunk.text);
      expect(chunkHash(text)).toBe(chunk.hash);
    }
  });
});
