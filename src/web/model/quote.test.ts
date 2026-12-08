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
  it('没有转发也没有回复：没有引用行（不是空数组）', () => {
    expect(quotesOf(undefined, '洛璃', time)).toBeUndefined();
    expect(quotesOf({}, '洛璃', time)).toBeUndefined();
  });

  it('转发：「转发自 来源 · 原消息的时间」', () => {
    expect(quotesOf({ forward }, '洛璃', time)).toEqual([
      { kind: 'forward', text: '转发自 某频道 · T1000' },
    ]);
  });

  it('回复别人：名称、名称的颜色取自用户 id（没有 id 时取名称）、内容', () => {
    expect(quotesOf({ replyTo: reply }, '洛璃', time)).toEqual([
      { kind: 'reply', label: '回复', name: '小明', colorKey: '1001', text: '明天几点开会？' },
    ]);
    expect(quotesOf({ replyTo: { name: '小明' } }, '洛璃', time)).toEqual([
      { kind: 'reply', label: '回复', name: '小明', colorKey: '小明' },
    ]);
  });

  it('回复洛璃自己的消息：名称写助手现在的名字，不带颜色的键', () => {
    expect(
      quotesOf({ replyTo: { name: '洛璃', assistant: true, text: '好呀' } }, '星星', time),
    ).toEqual([{ kind: 'reply', label: '回复', name: '星星', assistant: true, text: '好呀' }]);
  });

  it('被回复的消息在别的聊天里：名称后面标「（其他聊天）」', () => {
    expect(
      quotesOf({ replyTo: { name: '读书会', external: true, text: '周六见' } }, '洛璃', time),
    ).toEqual([
      {
        kind: 'reply',
        label: '回复',
        name: '读书会',
        colorKey: '读书会',
        note: '（其他聊天）',
        text: '周六见',
      },
    ]);
  });

  it('被回复的消息没有内容：只有名称一行', () => {
    const [q] = quotesOf({ replyTo: { name: '小明', uid: '1001' } }, '洛璃', time)!;
    expect(q).not.toHaveProperty('text');
  });

  it('转发的时间不给格式函数时用全站的写法（今天只写钟点，更早带日期，不是今年的带年份）', () => {
    const [q] = quotesOf(
      { forward: { ...forward, createdAt: '2020-03-04T10:20:00.000Z' } },
      '洛璃',
    )!;
    expect(q).toMatchObject({ kind: 'forward' });
    expect((q as { text: string }).text).toMatch(/^转发自 某频道 · 2020-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('用户 id 是空字符串时，名称的颜色退回取名称', () => {
    const [q] = quotesOf({ replyTo: { name: '小明', uid: '' } }, '洛璃', time)!;
    expect(q).toMatchObject({ kind: 'reply', colorKey: '小明' });
  });

  it('又转发又回复：转发在上', () => {
    expect(quotesOf({ forward, replyTo: reply }, '洛璃', time)?.map((q) => q.kind)).toEqual([
      'forward',
      'reply',
    ]);
  });
});

describe('「此刻」里名字后面的标记', () => {
  it('没有转发也没有回复：没有标记', () => {
    expect(markOf(undefined, '洛璃')).toBeUndefined();
    expect(markOf({}, '洛璃')).toBeUndefined();
  });

  it('只写名称，不写时间和内容', () => {
    expect(markOf({ forward }, '洛璃')).toBe('转发自 某频道');
    expect(markOf({ replyTo: reply }, '洛璃')).toBe('回复 小明');
  });

  it('回复洛璃自己的消息写助手现在的名字', () => {
    expect(markOf({ replyTo: { name: '洛璃', assistant: true } }, '星星')).toBe('回复 星星');
  });

  it('被回复的消息在别的聊天里：还是只写名称，不带「（其他聊天）」，也不写内容', () => {
    expect(markOf({ replyTo: { name: '读书会', external: true, text: '周六见' } }, '洛璃')).toBe(
      '回复 读书会',
    );
  });

  it('被回复的消息没有内容：照样写「回复 名称」', () => {
    expect(markOf({ replyTo: { name: '小明', uid: '1001' } }, '洛璃')).toBe('回复 小明');
  });

  it('又转发又回复：用 · 隔开，转发在前', () => {
    expect(markOf({ forward, replyTo: reply }, '洛璃')).toBe('转发自 某频道 · 回复 小明');
  });
});

describe('从消息的 metadata 里取出这两样', () => {
  it('都没有是 undefined，有一样就带着', () => {
    expect(quoteMetaOf(undefined)).toBeUndefined();
    expect(quoteMetaOf({ createdAt: 'x' })).toBeUndefined();
    expect(quoteMetaOf({ createdAt: 'x', forward })).toEqual({ forward, replyTo: undefined });
  });
});
