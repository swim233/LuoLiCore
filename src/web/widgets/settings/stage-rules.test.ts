import { describe, expect, it } from 'vitest';
import type { Sel } from '../../model/settings-nav-rules';
import { firstPages, settle, turnTo, wanted } from './stage-rules';
import type { Pages } from './stage-rules';

const A: Sel = { t: 'source', id: 'a' };
const B: Sel = { t: 'source', id: 'b' };
const start = (group: string, sel: Sel | null = null) => firstPages(wanted(group, sel));
const go = (s: Pages, group: string, sel: Sel | null = null) => turnTo(s, wanted(group, sel));
/** 每一页写成「id 位置」，藏好的加一个 * */
const look = (s: Pages) => s.list.map((p) => `${p.id} ${p.place}${p.still ? '*' : ''}`);
const listOf = (s: Pages) => s.list.find((p) => !p.sel)!;

describe('设置右边的几页', () => {
  it('进第二层时列表留在下面，淡完了藏好；退回来是同一份，那一项淡完拿走', () => {
    const list = start('model');
    const deep = go(list, 'model', A);
    expect(deep.dir).toBe(1);
    expect(look(deep)).toEqual(['model under', 'model/source:a on']);
    const rest = settle(deep, 'model');
    expect(look(rest)).toEqual(['model under*', 'model/source:a on']);
    const back = go(rest, 'model');
    expect(back.dir).toBe(-1);
    expect(look(back)).toEqual(['model on', 'model/source:a out']);
    expect(look(settle(back, 'model/source:a'))).toEqual(['model on']);
  });

  it('退到一半又点进同一项：接着用正在淡掉的那一份', () => {
    const back = go(go(start('model'), 'model', A), 'model');
    const again = go(back, 'model', A);
    expect(again.dir).toBe(1);
    expect(look(again)).toEqual(['model under', 'model/source:a on']);
  });

  it('从一项换到另一项（来源添加好了）：列表还是那一份', () => {
    const first = settle(go(start('model'), 'model', A), 'model');
    const next = go(first, 'model', B);
    expect(next.dir).toBe(1);
    expect(look(next)).toEqual(['model under*', 'model/source:a out', 'model/source:b on']);
    expect(listOf(next).id).toBe(listOf(first).id);
  });

  it('第二层里换分组：藏着的列表直接拿走，眼前的淡掉', () => {
    const deep = settle(go(start('model'), 'model', A), 'model');
    const other = go(deep, 'reply');
    expect(other.dir).toBe(0);
    expect(look(other)).toEqual(['model/source:a out', 'reply on']);
  });

  it('一打开就在第二层：列表先藏着', () => {
    expect(look(start('model', A))).toEqual(['model under*', 'model/source:a on']);
  });

  it('日志展开的一行不算一层', () => {
    expect(wanted('logs', { t: 'log', at: 1 })).toHaveLength(1);
  });
});
