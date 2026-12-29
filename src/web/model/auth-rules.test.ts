import { describe, expect, it } from 'vitest';
import {
  HINT_TEXT,
  NEW_PASSWORD_TEXT,
  accountErrorText,
  newPasswordProblem,
  passkeyHint,
  passwordHint,
  renamedTo,
} from './auth-rules';

/* 登录页和「账号」一组的纯逻辑：提示怎么写、新密码查哪几条、通行密钥那一行的小字 */

describe('登录页的提示', () => {
  it('密码登录的出错代号换成提示；通行密钥的代号不在这里', () => {
    expect(passwordHint('wrong-password')).toBe('wrong');
    expect(passwordHint('locked')).toBe('locked');
    expect(passwordHint('paused')).toBe('paused');
    expect(passwordHint('no-password')).toBe('unset');
    expect(passwordHint('unreachable')).toBe('down');
    expect(passwordHint('passkey-failed')).toBeNull();
  });
  it('通行密钥：用户自己取消的不提示，连不上写连不上，别的都写验证失败', () => {
    expect(passkeyHint('cancelled')).toBeNull();
    expect(passkeyHint('unreachable')).toBe('down');
    expect(passkeyHint('passkey-failed')).toBe('passkey');
  });
});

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
  it('接口回的出错：当前密码错、被锁、暂停、连不上', () => {
    expect(accountErrorText('wrong-password')).toBe('当前密码错误');
    expect(accountErrorText('locked')).toBe('尝试次数过多，请稍后再试');
    expect(accountErrorText('paused')).toBe(HINT_TEXT.paused);
    expect(accountErrorText('unreachable')).toBe('无法连接核心服务');
    expect(accountErrorText('exists')).toBeNull();
  });
});

describe('通行密钥', () => {
  it('改名：去掉首尾空白；空的、和原来一样的不用存', () => {
    expect(renamedTo('Chrome · Android', '  我的手机 ')).toBe('我的手机');
    expect(renamedTo('Chrome · Android', '   ')).toBeNull();
    expect(renamedTo('Chrome · Android', 'Chrome · Android ')).toBeNull();
  });
});
