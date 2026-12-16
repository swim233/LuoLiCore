/* 网页会话的时间线里各个条目的先后（纯函数；sessions/Timeline.tsx 里网页会话的时间线经 items.tsx 把历史里的行和这个标签页发的请求交给它）。
   - 历史里的行按序号排；
   - 这个标签页发的请求里还没写进历史的回复（inflight）两种放法：
     还在进行的（没收尾），放在第一条排队的消息前面（回复开始之后写进历史的消息排在它后面），没有排队的就放最后；
     已经收尾的（出错、中止，没写进历史；比如还在思考就被中止的回复一个字也不写进历史），放在触发它的那条消息的后面（请求记着发出的那条消息的序号），
     之后又发的消息、它们的回复都排在它后面，照发生的先后。找不到触发它的那条消息（比已经取到的最早一条还早）时按进行中的放；
   - 「正在回复」（这个标签页发的请求在等回复、还没有内容）和进行中的回复放在一起。 */
export interface PlaceRow {
  seq: number;
}
export interface PlaceFlight {
  /** 请求收尾了（完成、出错、中止） */
  finished: boolean;
  /** 它发出的那条消息的序号（服务收下以后才知道） */
  seq?: number;
}
export type Slot<R, F> =
  { kind: 'row'; row: R } | { kind: 'flight'; flight: F } | { kind: 'typing' };

export function placeSlots<R extends PlaceRow, F extends PlaceFlight>(
  rows: readonly R[],
  inflight: readonly F[],
  typing: boolean,
  queuedFrom: number | undefined,
): Slot<R, F>[] {
  // 已经收尾的：排在触发它的那条消息（序号不超过 seq 的最后一条）后面
  const after = new Map<number, F[]>();
  const loose: F[] = [];
  for (const f of inflight) {
    let at = -1;
    if (f.finished && f.seq !== undefined)
      for (let i = rows.length - 1; i >= 0; i--)
        if (rows[i]!.seq <= f.seq) {
          at = i;
          break;
        }
    if (at < 0) loose.push(f);
    else after.set(at, [...(after.get(at) ?? []), f]);
  }
  const out: Slot<R, F>[] = [];
  let placed = false;
  const placeLoose = () => {
    placed = true;
    for (const f of loose) out.push({ kind: 'flight', flight: f });
    if (typing) out.push({ kind: 'typing' });
  };
  rows.forEach((row, i) => {
    if (!placed && (loose.length || typing) && queuedFrom !== undefined && row.seq >= queuedFrom)
      placeLoose();
    out.push({ kind: 'row', row });
    for (const f of after.get(i) ?? []) out.push({ kind: 'flight', flight: f });
  });
  if (!placed) placeLoose();
  return out;
}
