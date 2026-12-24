import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { autosize, charCount } from './autosize';
import { resolveFormConfig } from './config';
import { PasswordInput } from './Input';
import type { PasswordInputProps } from './Input';
import { blurAction } from './list-blur';
import { cleanList, insertBlankAt, removeAt, updateAt } from './list-edit';
import {
  dropRow,
  firstBlankRow,
  initRows,
  insertRow,
  leaveRow,
  liveCount,
  liveIndexOf,
  pruneBlankRows,
  reconcileRows,
  settleRow,
} from './list-rows';
import type { Row } from './list-rows';

describe('多行输入长高的计算', () => {
  const base = { lineHeight: 18, padding: 12, minRows: 3, maxRows: 8 };
  it('内容不到最少行数时按最少行数', () => {
    expect(autosize({ ...base, scrollHeight: 30 })).toEqual({ height: 66, overflow: false });
  });
  it('内容超过最多行数时停在上限，并且要出滚动条', () => {
    expect(autosize({ ...base, scrollHeight: 400 })).toEqual({ height: 156, overflow: true });
  });
  it('内容正好等于上限时不出滚动条（贴着上限不闪滚动条）', () => {
    expect(autosize({ ...base, scrollHeight: 156 })).toEqual({ height: 156, overflow: false });
    expect(autosize({ ...base, scrollHeight: 156.4 })).toEqual({ height: 156, overflow: false });
  });
});

describe('字数', () => {
  it('按「字」数，不是 UTF-16 码元数：表情、生僻字算一个', () => {
    expect(charCount('abc')).toBe(3);
    expect(charCount('洛璃')).toBe(2);
    expect(charCount('😀😀')).toBe(2);
    expect(charCount('𠮷')).toBe(1);
    expect(charCount('')).toBe(0);
  });
});

describe('列表编辑（数据）', () => {
  it('删掉第 i 项、改第 i 项，不改原数组', () => {
    const src = ['a', 'b', 'c'];
    expect(removeAt(src, 1)).toEqual(['a', 'c']);
    expect(updateAt(src, 1, 'x')).toEqual(['a', 'x', 'c']);
    expect(removeAt(src, 9)).toEqual(['a', 'b', 'c']);
    expect(src).toEqual(['a', 'b', 'c']);
  });
  it('插一个空行：插在末尾、插在中间，满了不插', () => {
    expect(insertBlankAt(['a'], 1)).toEqual(['a', '']);
    expect(insertBlankAt(['a', 'b'], 1)).toEqual(['a', '', 'b']);
    expect(insertBlankAt(['a', 'b'], 2, { max: 2 })).toEqual(['a', 'b']);
  });
  it('存下来之前过一遍：去空白、去空行、去重复（留第一个），默认不分大小写', () => {
    expect(cleanList([' a ', '', 'b', 'A', '  ', 'b'])).toEqual(['a', 'b']);
    expect(cleanList(['a', 'A'], { caseSensitive: true })).toEqual(['a', 'A']);
    expect(cleanList(['a', 'a'], { unique: false })).toEqual(['a', 'a']);
  });
});

describe('列表编辑（画面上的行）', () => {
  /* 测试里用固定的 id，好对着看 */
  const ids = (...x: string[]) => {
    let i = 0;
    return () => x[i++] ?? `z${i}`;
  };
  const mk = (phases: string, texts = ''): Row[] =>
    [...phases].map((c, i) => ({
      id: `r${i}`,
      text: texts[i] ?? '',
      phase: c === 'l' ? 'leaving' : c === 'e' ? 'entering' : 'idle',
    }));
  const phases = (rows: readonly Row[]) => rows.map((r) => `${r.id}:${r.phase[0]}`).join(' ');

  it('添加：插在第 n 个活着的行前面，新行是 entering；到头了插在最后', () => {
    expect(phases(insertRow(mk('ii'), 1, 'n'))).toBe('r0:i n:e r1:i');
    expect(phases(insertRow(mk('ii'), 2, 'n'))).toBe('r0:i r1:i n:e');
    expect(phases(insertRow(mk(''), 0, 'n'))).toBe('n:e');
  });
  it('添加时正在离开的行留在原地，新行插在它们后面（用第 n 个活着的行定位置）', () => {
    expect(phases(insertRow(mk('ili'), 1, 'n'))).toBe('r0:i r1:l n:e r2:i');
    expect(phases(insertRow(mk('il'), 1, 'n'))).toBe('r0:i r1:l n:e');
  });
  it('重复点同一行的删除：不再改它（字还是第一次冻住的）', () => {
    const once = leaveRow(mk('ii'), 'r0', '甲');
    const twice = leaveRow(once, 'r0', '乙');
    expect(twice[0]?.text).toBe('甲');
  });
  it('离开完了：拿掉；只拿 leaving 的，活着的行不会被误删', () => {
    expect(phases(dropRow(mk('ili'), 'r1'))).toBe('r0:i r2:i');
    expect(phases(dropRow(mk('ili'), 'r0'))).toBe('r0:i r1:l r2:i');
  });
  it('长出来了：entering 变平常的；别的阶段不变', () => {
    expect(phases(settleRow(mk('ie'), 'r1'))).toBe('r0:i r1:i');
    expect(phases(settleRow(mk('il'), 'r1'))).toBe('r0:i r1:l');
  });
  it('有重复值的列表删其中一行：动的是被点的那一行（按 id，不按内容）', () => {
    const items = ['a', 'a'];
    const rows = mk('ii');
    const i = liveIndexOf(rows, 'r1');
    const next = leaveRow(rows, 'r1', items[i] ?? '');
    expect(phases(next)).toBe('r0:i r1:l');
    expect(removeAt(items, i)).toEqual(['a']);
  });
  it('连加三行、连删三行、加了马上删、删到一半再加：数据和画面始终对得上', () => {
    let items: string[] = ['a'];
    let rows: readonly Row[] = initRows(items, ids('r0'));
    const n = ids('n1', 'n2', 'n3', 'n4', 'n5');
    const add = () => {
      const at = items.length;
      rows = insertRow(rows, at, n());
      items = insertBlankAt(items, at);
    };
    const del = (id: string) => {
      const i = liveIndexOf(rows, id);
      rows = leaveRow(rows, id, items[i] ?? '');
      items = removeAt(items, i);
    };
    add();
    add();
    add();
    expect(items).toHaveLength(4);
    expect(liveCount(rows)).toBe(4);
    del('n2');
    expect(liveCount(rows)).toBe(items.length);
    add(); // 删到一半（n2 还在离开）再加
    expect(items).toHaveLength(4);
    expect(liveCount(rows)).toBe(4);
    expect(rows.some((r) => r.id === 'n2' && r.phase === 'leaving')).toBe(true);
    del('n1');
    del('n3');
    del('n3'); // 重复点
    expect(items).toHaveLength(2);
    expect(liveCount(rows)).toBe(2);
    for (const id of ['n1', 'n2', 'n3']) rows = dropRow(rows, id);
    expect(rows.every((r) => r.phase !== 'leaving')).toBe(true);
    expect(rows).toHaveLength(2);
    add();
    del('n4'); // 加了马上删
    expect(liveCount(rows)).toBe(items.length);
    rows = dropRow(rows, 'n4');
    expect(rows.map((r) => r.id)).toEqual(['r0', 'n5']);
  });
  it('找第一个空着的行：正在离开的不算，写着空格的也算空', () => {
    expect(firstBlankRow(mk('iii'), ['a', '', 'c'])).toBe('r1');
    expect(firstBlankRow(mk('iii'), ['a', 'b', 'c'])).toBeNull();
    expect(firstBlankRow(mk('ili'), ['a', '  '])).toBe('r2');
    expect(firstBlankRow(mk(''), [])).toBeNull();
  });
  it('焦点离开整个列表：所有空行一起离开、数据里去掉它们；没有空行就什么也不变', () => {
    const out = pruneBlankRows(mk('iiii'), ['a', '', 'c', ' ']);
    expect(out).not.toBeNull();
    expect(phases(out?.rows ?? [])).toBe('r0:i r1:l r2:i r3:l');
    expect(out?.items).toEqual(['a', 'c']);
    expect(pruneBlankRows(mk('ii'), ['a', 'b'])).toBeNull();
    expect(pruneBlankRows(mk('il'), ['a'])).toBeNull();
  });
  it('数据被外面换了（长度对不上）：整个重来，没有正在离开的、不播动画；对得上就原样', () => {
    const rows = mk('ile');
    const same = reconcileRows(rows, ['x', 'y'], ids('q'));
    expect(same).toBe(rows);
    const reset = reconcileRows(rows, ['x'], ids('q0'));
    expect(phases(reset)).toBe('q0:i');
  });
});

describe('列表编辑：焦点离开时空行什么时候消失', () => {
  const base = { toInside: false, toNothing: false, windowHasFocus: true, pointerDown: false };
  it('焦点还在列表里（别的行、删除钮、添加钮）：不收，鼠标按着也不收', () => {
    expect(blurAction({ ...base, toInside: true })).toBe('keep');
    expect(blurAction({ ...base, toInside: true, pointerDown: true })).toBe('keep');
  });
  it('键盘 Tab 出去、代码把焦点挪走：马上收', () => {
    expect(blurAction(base)).toBe('now');
    expect(blurAction({ ...base, toNothing: true })).toBe('now');
  });
  it('鼠标按下带走焦点（点了别的钮、别的输入框、页面空白处）：等抬起以后再收', () => {
    expect(blurAction({ ...base, pointerDown: true })).toBe('after-release');
    expect(blurAction({ ...base, toNothing: true, pointerDown: true })).toBe('after-release');
  });
  it('窗口失焦（焦点没去任何元素、页面也没焦点了）：不收，鼠标按没按着都一样', () => {
    expect(blurAction({ ...base, toNothing: true, windowHasFocus: false })).toBe('keep');
    expect(blurAction({ ...base, toNothing: true, windowHasFocus: false, pointerDown: true })).toBe(
      'keep',
    );
  });
  it('页面没焦点、但焦点去了一个具体的元素（比如 iframe 里的）：照常算离开', () => {
    expect(blurAction({ ...base, windowHasFocus: false })).toBe('now');
  });
});

describe('表单配置', () => {
  it('后面的盖过前面的，undefined 不盖', () => {
    const c = resolveFormConfig({ size: 'sm' }, { size: undefined, layout: 'row' });
    expect(c.size).toBe('sm');
    expect(c.layout).toBe('row');
  });
});

describe('密钥框和密码框', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  /* 只认遮字这一条样式的浏览器 */
  const masking = {
    supports: (prop: string, value: string) => prop === '-webkit-text-security' && value === 'disc',
  };
  /* 画出来的 <input> 上的属性 */
  const attrs = (props: PasswordInputProps) => {
    const html = renderToStaticMarkup(createElement(PasswordInput, props));
    const tag = /<input[^>]*>/.exec(html)?.[0] ?? '';
    return Object.fromEntries(
      [...tag.matchAll(/ ([\w-]+)="([^"]*)"/g)].map((m) => [(m[1] ?? '').toLowerCase(), m[2]]),
    );
  };
  it('没传 autoComplete 的不是密码框（浏览器不会把存着的登录密码填进来），字遮着', () => {
    vi.stubGlobal('CSS', masking);
    expect(attrs({})).toMatchObject({ type: 'text', autocomplete: 'off', 'data-masked': '' });
  });
  it('浏览器不认遮字的样式时退回密码框，字不会明着显示', () => {
    for (const css of [undefined, { supports: () => false }]) {
      vi.stubGlobal('CSS', css);
      const got = attrs({});
      expect(got).toMatchObject({ type: 'password', autocomplete: 'off' });
      expect(got).not.toHaveProperty('data-masked');
    }
  });
  it('传了的是真的密码框，autoComplete 原样带着', () => {
    vi.stubGlobal('CSS', masking);
    const got = attrs({ autoComplete: 'current-password' });
    expect(got).toMatchObject({ type: 'password', autocomplete: 'current-password' });
    expect(got).not.toHaveProperty('data-masked');
  });
});
