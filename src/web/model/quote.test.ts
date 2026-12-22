import { describe, expect, it } from 'vitest';
import { markOf, quoteMetaOf, quotesOf } from './quote';
import type { QuoteMeta } from './quote';

/* 转发自哪里、回复了哪一条：面板把消息的两样数据变成气泡上的引用行、「此刻」里名字后面的标记 */
const time = (ms: number) => `T${ms}`;
const forward: NonNullable<QuoteMeta['forward']> = {
  name: '某频道',
  type: 'channel',
  createdAt: '1970-01-01T00:00:01.000Z',
};
const reply = { name: '小明', uid: '1001', text: '明天几点开会？' };

describe('气泡上的引用行', () => {
  it('回复别人：名称、名称的颜色取自用户 id（没有 id 时取名称）、内容', () => {
    expect(quotesOf({ replyTo: reply }, '洛璃', time)).toEqual([
      { kind: 'reply', label: '回复', name: '小明', colorKey: '1001', text: '明天几点开会？' },
    ]);
    expect(quotesOf({ replyTo: { name: '小明' } }, '洛璃', time)).toEqual([
      { kind: 'reply', label: '回复', name: '小明', colorKey: '小明' },
    ]);
  });

  it('转发的时间不给格式函数时用全站的写法（今天只写钟点，更早带日期，不是今年的带年份）', () => {
    const [q] = quotesOf(
      { forward: { ...forward, createdAt: '2020-03-04T10:20:00.000Z' } },
      '洛璃',
    )!;
    expect(q).toMatchObject({ kind: 'forward' });
    expect((q as { text: string }).text).toMatch(/^转发自 某频道 · 2020-\d{2}-\d{2} \d{2}:\d{2}$/);
  });
});

describe('「此刻」里名字后面的标记', () => {
  it('只写名称，不写时间和内容', () => {
    expect(markOf({ forward }, '洛璃')).toBe('转发自 某频道');
    expect(markOf({ replyTo: reply }, '洛璃')).toBe('回复 小明');
  });
});

describe('从消息的 metadata 里取出这两样', () => {
  it('都没有是 undefined，有一样就带着', () => {
    expect(quoteMetaOf(undefined)).toBeUndefined();
    expect(quoteMetaOf({ createdAt: 'x' })).toBeUndefined();
    expect(quoteMetaOf({ createdAt: 'x', forward })).toEqual({ forward, replyTo: undefined });
  });
});
