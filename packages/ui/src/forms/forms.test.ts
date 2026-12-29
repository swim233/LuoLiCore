import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { autosize } from './autosize';
import { PasswordInput } from './Input';
import type { PasswordInputProps } from './Input';
import { blurAction } from './list-blur';
import { cleanList, insertBlankAt, removeAt, updateAt } from './list-edit';
import { dropRow, initRows, insertRow, leaveRow, liveCount, liveIndexOf } from './list-rows';
import type { Row } from './list-rows';

describe('多行输入长高的计算', () => {
  const base = { lineHeight: 18, padding: 12, minRows: 3, maxRows: 8 };
  it('内容超过最多行数时停在上限，并且要出滚动条', () => {
    expect(autosize({ ...base, scrollHeight: 400 })).toEqual({ height: 156, overflow: true });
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
});

describe('列表编辑：焦点离开时空行什么时候消失', () => {
  const base = { toInside: false, toNothing: false, windowHasFocus: true, pointerDown: false };
  it('鼠标按下带走焦点（点了别的钮、别的输入框、页面空白处）：等抬起以后再收', () => {
    expect(blurAction({ ...base, pointerDown: true })).toBe('after-release');
    expect(blurAction({ ...base, toNothing: true, pointerDown: true })).toBe('after-release');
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
