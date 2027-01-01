import { describe, expect, it } from 'vitest';
import { NEW_PASSWORD_TEXT, newPasswordProblem, renamedTo } from './auth-rules';

/* 「账号」一组的纯逻辑：新密码查哪几条、通行密钥改名存不存 */

describe('新密码', () => {
  it('不足 12 个字符：按码点数，不看字符种类', () => {
    expect(newPasswordProblem('12345678901', '12345678901')).toBe('short');
    expect(newPasswordProblem('12345678901a', '12345678901a')).toBeNull();
    // 12 个表情是 12 个码点（UTF-16 里是 24 个单元）
    expect(newPasswordProblem('😀'.repeat(12), '😀'.repeat(12))).toBeNull();
    expect(newPasswordProblem('😀'.repeat(11), '😀'.repeat(11))).toBe('short');
  });
  it('两次写得不一样：先查长度，再查一致', () => {
    expect(newPasswordProblem('abcdefghijkl', 'abcdefghijkm')).toBe('mismatch');
    expect(newPasswordProblem('short', 'different')).toBe('short');
    expect(NEW_PASSWORD_TEXT).toEqual({
      short: '新密码至少 12 个字符',
      mismatch: '两次输入的新密码不一致',
    });
  });
});

describe('通行密钥', () => {
  it('改名：去掉首尾空白；空的、和原来一样的不用存', () => {
    expect(renamedTo('Chrome · Android', '  我的手机 ')).toBe('我的手机');
    expect(renamedTo('Chrome · Android', '   ')).toBeNull();
    expect(renamedTo('Chrome · Android', 'Chrome · Android ')).toBeNull();
  });
});
