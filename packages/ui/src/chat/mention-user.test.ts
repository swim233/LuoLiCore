import { describe, expect, it } from 'vitest';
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
