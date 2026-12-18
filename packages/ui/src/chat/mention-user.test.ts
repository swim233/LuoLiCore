import { describe, expect, it } from 'vitest';
import { hlTokens } from './Hl';
import { mentionUsername } from './mention-user';

describe('能点的 @用户名', () => {
  it('5 到 32 位英文字母、数字、下划线，返回不带 @ 的用户名，大小写原样', () => {
    expect(mentionUsername('@xiaoming')).toBe('xiaoming');
    expect(mentionUsername('@XiaoMing_01')).toBe('XiaoMing_01');
    expect(mentionUsername('@abcde')).toBe('abcde');
    expect(mentionUsername('@a_b_c')).toBe('a_b_c');
    expect(mentionUsername('@_____')).toBe('_____');
    expect(mentionUsername('@' + 'a'.repeat(32))).toBe('a'.repeat(32));
  });

  it('4 位、33 位不认', () => {
    expect(mentionUsername('@abcd')).toBeNull();
    expect(mentionUsername('@' + 'a'.repeat(33))).toBeNull();
  });

  it('中文的、夹了中文的、带别的符号的不认', () => {
    expect(mentionUsername('@小明同学')).toBeNull();
    expect(mentionUsername('@abcde中')).toBeNull();
    expect(mentionUsername('@abc-de')).toBeNull();
    expect(mentionUsername('abcde')).toBeNull();
    expect(mentionUsername('@')).toBeNull();
  });

  it('前面是字母、数字、下划线不认（邮箱里的 @）；前面是空格、标点、中文，或在开头都认', () => {
    expect(mentionUsername('@example', 'r')).toBeNull();
    expect(mentionUsername('@example', '9')).toBeNull();
    expect(mentionUsername('@example', '_')).toBeNull();
    expect(mentionUsername('@example', ' ')).toBe('example');
    expect(mentionUsername('@example', '，')).toBe('example');
    expect(mentionUsername('@example', '看')).toBe('example');
    expect(mentionUsername('@example', '(')).toBe('example');
    expect(mentionUsername('@example', undefined)).toBe('example');
  });
});

describe('正文分段里的能点的 @', () => {
  const mentions = { name: '洛璃', wakeWords: ['nori'], username: 'luoli_bot' };
  const users = (text: string, hits = true, plain = false) =>
    hlTokens(text, hits, mentions, plain)
      .filter((t) => t.user)
      .map((t) => t.user);

  it('群友的用户名能点，类名仍是原来的 @ 高亮', () => {
    const toks = hlTokens('问问 @xiaoming 吧', true, mentions);
    const at = toks.find((t) => t.user);
    expect(at).toEqual({ t: '@xiaoming', c: 'll-hi-at', user: 'xiaoming' });
  });

  it('提到助手的（名字、唤醒词、bot 的用户名）不能点，仍是「提到」的高亮', () => {
    expect(users('@nori 在吗')).toEqual([]);
    expect(users('@luoli_bot 在吗')).toEqual([]);
    expect(users('@NORI 在吗')).toEqual([]);
    const hit = hlTokens('@nori 在吗', true, mentions).find((t) => t.t === '@nori');
    expect(hit?.c).toBe('ll-hi-at ll-hi-hit');
    // 助手自己的回复里（hits 为假）提到她自己的 @ 同样不能点
    expect(users('@nori 在吗', false)).toEqual([]);
  });

  it('中文的、4 位的、邮箱里的不能点', () => {
    expect(users('@小明同学 你好')).toEqual([]);
    expect(users('@abcd 你好')).toEqual([]);
    expect(users('写给 user@example.com 吧')).toEqual([]);
  });

  it('一段话里有几个就能点几个；plain 的都不能点', () => {
    expect(users('@alice_01 和 @Bob_Smith 都来')).toEqual(['alice_01', 'Bob_Smith']);
    expect(users('@alice_01 和 @Bob_Smith 都来', true, true)).toEqual([]);
  });
});
