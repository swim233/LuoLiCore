import { describe, expect, it } from 'vitest';
import { placeSlots } from './place';
import type { PlaceFlight, PlaceRow, Slot } from './place';

/* 对话时间线里的先后：历史里的行、这个标签页发的还没写进历史的回复（进行中的、已经收尾的）、「正在回复」 */
interface Row extends PlaceRow {
  id: string;
}
interface Flight extends PlaceFlight {
  key: string;
}
const row = (id: string, seq: number): Row => ({ id, seq });
const live = (key: string, seq?: number): Flight => ({ key, finished: false, seq });
const done = (key: string, seq?: number): Flight => ({ key, finished: true, seq });
const names = (slots: Slot<Row, Flight>[]) =>
  slots.map((s) => (s.kind === 'row' ? s.row.id : s.kind === 'flight' ? s.flight.key : 'typing'));

describe('placeSlots', () => {
  it('没有请求：历史里的行照序号', () => {
    expect(names(placeSlots([row('a', 1), row('b', 2)], [], false, undefined))).toEqual(['a', 'b']);
  });

  it('进行中的回复放最后；有排队的消息时放在第一条排队的消息前面，「正在回复」跟着它', () => {
    const rows = [row('u1', 1), row('u2', 2), row('u3', 3)];
    expect(names(placeSlots(rows, [live('f1', 1)], false, undefined))).toEqual([
      'u1',
      'u2',
      'u3',
      'f1',
    ]);
    expect(names(placeSlots(rows, [live('f1', 1)], false, 2))).toEqual(['u1', 'f1', 'u2', 'u3']);
    expect(names(placeSlots(rows, [], true, 2))).toEqual(['u1', 'typing', 'u2', 'u3']);
    expect(names(placeSlots(rows, [], true, undefined))).toEqual(['u1', 'u2', 'u3', 'typing']);
  });

  it('思考时被中止的回复（没写进历史）：再发一句、等回复出来，先后是那句话、中止的回复、新的一句和它的回复', () => {
    // u1 是触发中止的那条（序号 1），之后发了 u2（序号 2），它的回复 r2 写进历史了（序号 3）
    const rows = [row('u1', 1), row('u2', 2), row('r2', 3)];
    expect(names(placeSlots(rows, [done('aborted', 1)], false, undefined))).toEqual([
      'u1',
      'aborted',
      'u2',
      'r2',
    ]);
  });

  it('新的回复正在生成、中止的那个留在原处：新的在最后，「正在回复」也在最后', () => {
    const rows = [row('u1', 1), row('u2', 2)];
    expect(names(placeSlots(rows, [done('aborted', 1), live('f2', 2)], true, undefined))).toEqual([
      'u1',
      'aborted',
      'u2',
      'f2',
      'typing',
    ]);
  });

  it('已经收尾的回复排在触发它的那条消息后面，哪怕那条不是最后一条：序号取不超过它的最后一条行（中间隔着别的消息、事件）', () => {
    const rows = [row('u1', 1), row('e', 2), row('u2', 4)];
    expect(names(placeSlots(rows, [done('f', 3)], false, undefined))).toEqual([
      'u1',
      'e',
      'f',
      'u2',
    ]);
  });

  it('触发它的消息就是最后一条：排在最后；同一条消息后面的几个按原来的先后', () => {
    const rows = [row('u1', 1), row('u2', 2)];
    expect(names(placeSlots(rows, [done('f1', 2), done('f2', 2)], false, undefined))).toEqual([
      'u1',
      'u2',
      'f1',
      'f2',
    ]);
  });

  it('找不到触发它的消息（比取到的最早一条还早）、或者不知道序号：按进行中的放', () => {
    const rows = [row('u5', 5), row('u6', 6)];
    expect(names(placeSlots(rows, [done('old', 2)], false, undefined))).toEqual([
      'u5',
      'u6',
      'old',
    ]);
    expect(names(placeSlots(rows, [done('noseq')], false, 6))).toEqual(['u5', 'noseq', 'u6']);
  });

  it('已经收尾的不受排队的影响，进行中的放在第一条排队的消息前面', () => {
    const rows = [row('u1', 1), row('u2', 2), row('u3', 3)];
    expect(names(placeSlots(rows, [done('aborted', 1), live('f', 2)], false, 3))).toEqual([
      'u1',
      'aborted',
      'u2',
      'f',
      'u3',
    ]);
  });
});
