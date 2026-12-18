import { createHash } from 'node:crypto';
import type { HistoryRow } from './rows.js';

// 语义检索按一小段对话算向量（docs/behavior/history.md「切小段」）：一段（会话的段）里进了检索表的消息，按先后连成几串，
// 每串开窗切成几块；她的回复单独成块。块的文字随时能从检索表算出来，search.db 里只存块的位置和文字的指纹

/** 切小段的几个数（第 6 步用合成语料调） */
export const chunking = {
  /** 相邻两条隔超过这么久（毫秒）就断开成两串 */
  gapMs: 10 * 60_000,
  /** 一窗几条 */
  window: 8,
  /** 每次往后挪几条 */
  stride: 4,
  /** 一条最多取多少字（按码点） */
  lineChars: 300,
} as const;

/** 一块：覆盖的序号区间（第一条和最后一条），是不是她的回复块，文字和它的指纹 */
export type Chunk = {
  first: number;
  last: number;
  assistant: boolean;
  text: string;
  hash: string;
};

/** 块的文字的指纹（文字没变就不重算） */
export function chunkHash(text: string): string {
  return createHash('sha256').update(text).digest('base64url').slice(0, 22);
}

/** 一条写成块里的一行「名字：正文」：别人的显示名、事件写「事件」、她的回复写「你」；正文压空白、截到 300 字 */
function lineOf(row: HistoryRow): string {
  const name =
    row.kind === 'assistant' ? '你' : row.kind === 'event' ? '事件' : (row.author?.name ?? '');
  const body = [...row.text.replace(/\s+/g, ' ').trim()].slice(0, chunking.lineChars).join('');
  return name === '' ? body : `${name}：${body}`;
}

function chunkOf(rows: readonly HistoryRow[], assistant: boolean): Chunk {
  const text = rows.map(lineOf).join('\n');
  return { first: rows[0]!.seq, last: rows.at(-1)!.seq, assistant, text, hash: chunkHash(text) };
}

/**
 * 一段的块。rows 是这一段里进了表的消息，照序号从小到大。她的回复不进串，各自一块；别的消息按先后连成串，相邻两条
 * （中间隔着的她的回复不算）隔超过 10 分钟就断开（没有时间的不断开）。每串 8 条一窗，每次往后挪 4 条：不足 8 条的
 * 一串就是一窗，最后一窗不足 8 条时照样算，不和前一窗完全重复。块照第一条的序号排，同一条起头时串的块在前
 */
export function chunksOf(rows: readonly HistoryRow[]): Chunk[] {
  const chunks: Chunk[] = [];
  const runs: HistoryRow[][] = [];
  let run: HistoryRow[] = [];
  for (const row of rows) {
    if (row.kind === 'assistant') {
      chunks.push(chunkOf([row], true));
      continue;
    }
    const previous = run.at(-1);
    if (
      previous &&
      previous.at !== undefined &&
      row.at !== undefined &&
      row.at - previous.at > chunking.gapMs
    ) {
      runs.push(run);
      run = [];
    }
    run.push(row);
  }
  if (run.length > 0) runs.push(run);
  for (const members of runs) {
    for (let start = 0; ; start += chunking.stride) {
      chunks.push(chunkOf(members.slice(start, start + chunking.window), false));
      if (start + chunking.window >= members.length) break;
    }
  }
  return chunks.sort((a, b) => a.first - b.first || Number(a.assistant) - Number(b.assistant));
}

/**
 * 一块的文字照存着的位置重算：她的回复块是 first 那一条，串的块是 [first, last] 里不是她的回复的那几条（一窗是一串里
 * 连着的几条，中间只隔着她的回复）。rows 是这个区间里进了表的消息，照序号从小到大
 */
export function chunkTextOf(rows: readonly HistoryRow[], assistant: boolean): string {
  const members = rows.filter((row) => (row.kind === 'assistant') === assistant);
  return (assistant ? members.slice(0, 1) : members).map(lineOf).join('\n');
}
