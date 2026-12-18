import { describe, expect, it } from 'vitest';
import {
  HINT_TEXT,
  NEW_PASSWORD_TEXT,
  accountErrorText,
  addPasskeyErrorText,
  hintIsError,
  newPasswordProblem,
  passkeyHint,
  passkeyMeta,
  passwordHint,
  renamedTo,
} from './auth-rules';

/* 登录页和「账号」一组的纯逻辑：提示怎么写、新密码查哪几条、通行密钥那一行的小字。字照 .grill/phase-9/final.md */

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
  it('七句提示的原文', () => {
    expect(Object.values(HINT_TEXT)).toEqual([
      '密码错误',
      '尝试次数过多，请稍后再试',
      '密码登录已暂停，请使用通行密钥或稍后再试',
      '通行密钥验证失败',
      '尚未设置密码，请在服务器上运行 pnpm passwd',
      '登录已失效，请重新登录',
      '无法连接核心服务',
    ]);
  });
  it('尚未设置密码、登录已失效是一句交代，别的是出错', () => {
    expect(hintIsError('unset')).toBe(false);
    expect(hintIsError('expired')).toBe(false);
    expect(hintIsError('wrong')).toBe(true);
    expect(hintIsError('down')).toBe(true);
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
  const at = (y: number, mo: number, d: number, h: number, mi: number) =>
    new Date(y, mo - 1, d, h, mi).getTime();
  const now = at(2026, 12, 21, 12, 0);
  it('小字：添加于、最近使用，时间照带钟点的写法（今天写钟点，昨天写「昨天」，更早写月日）', () => {
    expect(
      passkeyMeta(
        { createdAt: at(2026, 12, 18, 15, 42), lastUsedAt: at(2026, 12, 20, 9, 10) },
        now,
      ),
    ).toBe('添加于 12-18 15:42 · 最近使用 昨天 09:10');
    expect(
      passkeyMeta(
        { createdAt: at(2026, 12, 18, 15, 42), lastUsedAt: at(2026, 12, 21, 9, 10) },
        now,
      ),
    ).toBe('添加于 12-18 15:42 · 最近使用 09:10');
  });
  it('没用过写「尚未使用」', () => {
    expect(passkeyMeta({ createdAt: at(2026, 12, 18, 15, 42), lastUsedAt: null }, now)).toBe(
      '添加于 12-18 15:42 · 尚未使用',
    );
  });
  it('添加没成功：这台设备已经有了；别的失败写原因；用户自己取消的不提示', () => {
    expect(addPasskeyErrorText('exists')).toBe('此设备已添加通行密钥');
    expect(addPasskeyErrorText('failed', '超时')).toBe('通行密钥添加失败：超时');
    expect(addPasskeyErrorText('cancelled')).toBeNull();
  });
  it('改名：去掉首尾空白；空的、和原来一样的不用存', () => {
    expect(renamedTo('Chrome · Android', '  我的手机 ')).toBe('我的手机');
    expect(renamedTo('Chrome · Android', '   ')).toBeNull();
    expect(renamedTo('Chrome · Android', 'Chrome · Android ')).toBeNull();
  });
});
