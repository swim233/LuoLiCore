import type { ReactNode } from 'react';
import type { MsgRow, Segment } from '../../model/types';
import { dayId, startsDay } from './days';
import type { RowKind } from './row-gaps';
import { DayLine, NewLine, SegView } from './SegView';
import { DIVIDER_KEY } from './timeline-rules';

/** 时间线里的一条，还没定带不带名字和时间、下面空多少（gone-timeline.tsx） */
export interface TlRow {
  key: string;
  kind: RowKind;
  at: number;
  /** 历史里的序号；还没写进历史的没有 */
  seq?: number;
  /** 人说的：谁。同一个人连着说的只有第一条带名字和时间 */
  who?: string;
  /** 能被移出上下文的消息 */
  row?: MsgRow;
  /** head：带名字和时间；spare：不带也画着，看不见（旁边的移出、放回时淡进淡出） */
  draw: (head: boolean, spare: boolean) => ReactNode;
}

/** 在消息之间补上换日、段的分隔线、以下是新消息 */
export function weave(
  rows: readonly TlRow[],
  {
    segs,
    hasMore,
    dividerSeq,
  }: { segs: readonly Segment[]; hasMore: boolean; dividerSeq: number | null },
): TlRow[] {
  const out: TlRow[] = [];
  let last: number | undefined;
  const put = (r: TlRow) => {
    const { at } = r;
    if (startsDay(at, last, hasMore))
      out.push({ key: dayId(at), kind: 'line', at, draw: () => <DayLine at={at} /> });
    if (!Number.isNaN(at)) last = Math.max(last ?? at, at);
    out.push(r);
  };
  /* 更早的没取完时，在已取到的最早一条之前开始的段，它的线在更上面 */
  const firstSeq = rows.find((r) => r.seq !== undefined)?.seq ?? 0;
  const left = segs.filter((s) => !hasMore || s.startSeq >= firstSeq);
  const segsUpTo = (seq: number) => {
    while (left[0] && left[0].startSeq <= seq) {
      const seg = left.shift()!;
      put({
        key: 'seg-' + seg.startSeq,
        kind: 'seg',
        at: Date.parse(seg.createdAt),
        draw: () => <SegView seg={seg} />,
      });
    }
  };
  for (const r of rows) {
    if (r.seq !== undefined) {
      segsUpTo(r.seq);
      if (r.seq === dividerSeq)
        put({ key: DIVIDER_KEY, kind: 'line', at: r.at, draw: () => <NewLine /> });
    }
    put(r);
  }
  segsUpTo(Infinity);
  return out;
}
