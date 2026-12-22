import { open, type FileHandle } from 'node:fs/promises';
import type { LogLine, LogsQuery, LogsResponse } from '../types.js';
import { matcher, timeOf } from './filter.js';

/** 日志从哪里读；redact 按此刻记着的秘密抹（早先写进去的行，那时还不知道后来换上的密钥） */
export type LogSource = { file: string; redact: (text: string) => string };

/** 一次最多给多少条 */
const pageLines = 200;
/** 一次大约最多扫多少字节，扫完正在看的那一行才停 */
const scanBytes = 4 * 1024 * 1024;
/** 一块多大：每读一块让出一次事件循环 */
const chunkBytes = 64 * 1024;
/** 一行最多给多少 */
const maxLineBytes = 64 * 1024;
const newline = 0x0a;

/** 读到一半文件被截短了：前面读的不作数 */
class Shrunk extends Error {}

/** 照条件取一批（LogsQuery、LogsResponse 见 types.ts）。读的时候文件被截短就从头再来 */
export async function readLogs(source: LogSource, query: LogsQuery): Promise<LogsResponse> {
  for (;;) {
    let handle: FileHandle;
    try {
      handle = await open(source.file, 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { lines: [], before: null, end: 0, ...(query.after ? { reset: true } : {}) };
    }
    try {
      return await readFrom(handle, source.redact, query);
    } catch (error) {
      if (!(error instanceof Shrunk)) throw error;
    } finally {
      await handle.close();
    }
  }
}

async function readFrom(
  handle: FileHandle,
  redact: LogSource['redact'],
  query: LogsQuery,
): Promise<LogsResponse> {
  // 之后新写进来的这一次不看
  const { size } = await handle.stat();

  async function read(at: number, length: number): Promise<Buffer> {
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(length), 0, length, at);
    if (bytesRead < length) throw new Shrunk();
    return buffer;
  }

  /** at 到 to（换行的位置）的一行，密钥已抹。chunk 是手上的一块，从 start 开始；这一行不全在里面就另读 */
  async function lineAt(at: number, to: number, chunk: Buffer, start: number): Promise<string> {
    // 太长的多读一截、抹完再截：先截的话，正好切在密钥中间时剩下的半截抹不掉
    const length = Math.min(to - at, maxLineBytes * 2);
    const from = at - start;
    const bytes =
      from >= 0 && from + length <= chunk.length
        ? chunk.subarray(from, from + length)
        : await read(at, length);
    const text = redact(bytes.toString());
    if (to - at <= maxLineBytes) return text;
    // stream：末尾切坏的半个字不要
    return new TextDecoder().decode(Buffer.from(text).subarray(0, maxLineBytes), { stream: true });
  }

  /** 从 from 往前一行一行给；from 是一行的开头 */
  async function* backward(from: number): AsyncGenerator<LogLine> {
    if (from === 0) return;
    /** 正在找开头的那一行，它的换行在哪里 */
    let to = from - 1;
    let chunk: Buffer = Buffer.alloc(0);
    let start = to;
    while (start > 0) {
      const next = Math.max(0, start - chunkBytes);
      chunk = await read(next, start - next);
      start = next;
      for (let i = chunk.length; i > 0;) {
        i = chunk.lastIndexOf(newline, i - 1);
        if (i < 0) break;
        const at = start + i + 1;
        yield { at, line: await lineAt(at, to, chunk, start) };
        to = start + i;
      }
    }
    yield { at: 0, line: await lineAt(0, to, chunk, start) };
  }

  /** 从 from 往后一行一行给，到 end 为止；next 是下一行的开头 */
  async function* forward(from: number): AsyncGenerator<LogLine & { next: number }> {
    let at = from;
    for (let start = from; start < end;) {
      const chunk = await read(start, Math.min(chunkBytes, end - start));
      for (let i = chunk.indexOf(newline); i >= 0; i = chunk.indexOf(newline, i + 1)) {
        const next = start + i + 1;
        yield { at, line: await lineAt(at, next - 1, chunk, start), next };
        at = next;
      }
      start += chunk.length;
    }
  }

  /** 最后一个换行之后：再往后的一行只写了一半，下次写全了再给 */
  async function completeEnd(): Promise<number> {
    for (let start = size; start > 0;) {
      const next = Math.max(0, start - chunkBytes);
      const i = (await read(next, start - next)).lastIndexOf(newline);
      if (i >= 0) return next + i + 1;
      start = next;
    }
    return 0;
  }

  async function firstTime(): Promise<string | undefined> {
    for await (const { line } of forward(0)) {
      const time = timeOf(line);
      if (time !== undefined) return time;
    }
    return undefined;
  }

  const end = await completeEnd();
  const first = await firstTime();
  const common = { before: null, end, ...(first === undefined ? {} : { first }) };
  const { before, after } = query;

  // 送来的位置都是某一行的开头；不是了，就是文件被截断过
  const given = after ?? before ?? 0;
  if (given > size || (given > 0 && (await read(given - 1, 1))[0] !== newline)) {
    return { ...common, lines: [], ...(after === undefined ? {} : { reset: true }) };
  }

  const matches = matcher(query);
  const lines: LogLine[] = [];
  if (after !== undefined) {
    let seen = after;
    for await (const { at, line, next } of forward(after)) {
      if (matches(line)) lines.push({ at, line });
      seen = next;
      if (lines.length === pageLines || seen - after >= scanBytes) break;
    }
    return { ...common, lines, end: seen };
  }
  const from = before ?? end;
  let seen = from;
  for await (const line of backward(from)) {
    if (matches(line.line)) lines.push(line);
    seen = line.at;
    if (lines.length === pageLines || from - seen >= scanBytes) break;
  }
  return { ...common, lines: lines.reverse(), before: seen > 0 ? seen : null };
}
