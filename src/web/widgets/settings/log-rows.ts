import type { LogEntry, LogRow } from '../../model/log-rules';

/* 日志的各条摆进卡片：一天一张。长列表一次只画看得见的几条，没有一个元素装得下整张卡片，
   所以由每一条自己画卡片的一截，这里算它是不是头一截、最后一截。不碰界面 */

/** 合并的一组不超过这么多条时，展开的几条放在同一条里，能看着它长开；更多的各占一条，直接出来 */
export const NEST_MAX = 30;

interface Slice {
  /** 卡片的头一截、最后一截 */
  top: boolean;
  bottom: boolean;
  /** 这一条是哪一天的（毫秒）；一直没有遇到带时间的行时没有 */
  day?: number;
}
export type LogSlot =
  | { kind: 'day'; key: string; time: number }
  | ({ kind: 'line'; key: string; entry: LogEntry } & Slice)
  | ({ kind: 'group'; key: string; entries: LogEntry[]; open: boolean; nested: boolean } & Slice);

export function slotsOf(rows: readonly LogRow[]): LogSlot[] {
  const out: LogSlot[] = [];
  let day: number | undefined;
  let nested = false;
  for (const row of rows) {
    if (row.kind === 'end') continue;
    if (row.kind === 'day') {
      const last = out.at(-1);
      if (last && last.kind !== 'day') last.bottom = true;
      day = row.time;
      out.push({ kind: 'day', key: row.key, time: row.time });
      continue;
    }
    if (row.kind === 'line' && row.member && nested) continue;
    const top = !out.length || out.at(-1)!.kind === 'day';
    if (row.kind === 'line') {
      day = row.entry.time ?? day;
      out.push({ kind: 'line', key: row.key, entry: row.entry, top, bottom: false, day });
    } else {
      nested = row.entries.length <= NEST_MAX;
      day = row.entries[0]!.time ?? day;
      const { key, entries, open } = row;
      out.push({ kind: 'group', key, entries, open, nested, top, bottom: false, day });
    }
  }
  const last = out.at(-1);
  if (last && last.kind !== 'day') last.bottom = true;
  return out;
}

const WIDE = 28;
/** 详情里半栏放不下的值，单独占一整行。中文按两格算 */
export const isLong = (value: string): boolean =>
  [...value].reduce((n, c) => n + (c > '\u2e7f' ? 2 : 1), 0) > WIDE;
