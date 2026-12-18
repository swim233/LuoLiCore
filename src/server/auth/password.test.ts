import { describe, expect, it } from 'vitest';
import {
  defaultScryptParams,
  hashPassword,
  minPasswordChars,
  passwordLongEnough,
  verifyPassword,
} from './password.js';

// 登录的密码（ADR-0034）：scrypt 的哈希，存成带参数的一串

describe('密码的哈希', () => {
  it('存成带参数的一串：算法、N、r、p、盐、哈希；同一个密码每次的盐不同', async () => {
    const first = await hashPassword('correct horse battery');
    const second = await hashPassword('correct horse battery');

    const { N, r, p } = defaultScryptParams;
    expect(first).toMatch(new RegExp(`^scrypt\\$N=${N},r=${r},p=${p}\\$[\\w-]{22}\\$[\\w-]{43}$`));
    expect(N).toBeGreaterThanOrEqual(2 ** 15);
    expect(second).not.toBe(first);
    expect(first).not.toContain('correct');
  });

  it('验：对的为真，错的、差一个字的为假', async () => {
    const stored = await hashPassword('correct horse battery');

    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
    expect(await verifyPassword('correct horse batter', stored)).toBe(false);
    expect(await verifyPassword('Correct horse battery', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('照存的那一串里的参数验：以后改了默认参数，旧的照样能验', async () => {
    const old = await hashPassword('correct horse battery', { N: 2 ** 14, r: 8, p: 2 });

    expect(old).toMatch(/^scrypt\$N=16384,r=8,p=2\$/);
    expect(await verifyPassword('correct horse battery', old)).toBe(true);
    expect(await verifyPassword('wrong horse battery', old)).toBe(false);
  });

  it('认不出来的一串（格式不对、参数超出范围）当作不对，不抛错', async () => {
    const good = await hashPassword('correct horse battery', { N: 1024, r: 8, p: 1 });
    const [, , salt, key] = good.split('$');
    for (const stored of [
      '',
      'plain-text-password',
      `bcrypt$N=1024,r=8,p=1$${salt}$${key}`,
      `scrypt$N=1000,r=8,p=1$${salt}$${key}`,
      `scrypt$N=${2 ** 22},r=8,p=1$${salt}$${key}`,
      `scrypt$N=1024,r=0,p=1$${salt}$${key}`,
      `scrypt$N=1024,r=8,p=1$${salt}$`,
      `scrypt$N=1024,r=8,p=1$${salt}$abc`,
    ]) {
      expect(await verifyPassword('correct horse battery', stored)).toBe(false);
    }
  });
});

describe('密码的长度', () => {
  it(`至少 ${minPasswordChars} 个字符，按码点数，不要求字符种类`, () => {
    expect(minPasswordChars).toBe(12);
    expect(passwordLongEnough('a'.repeat(11))).toBe(false);
    expect(passwordLongEnough('a'.repeat(12))).toBe(true);
    expect(passwordLongEnough('密'.repeat(12))).toBe(true);
    // 11 个 emoji 是 22 个 UTF-16 码元，仍是 11 个字符
    expect(passwordLongEnough('😀'.repeat(11))).toBe(false);
    expect(passwordLongEnough('😀'.repeat(12))).toBe(true);
    // 空白也算字符，不去首尾空白
    expect(passwordLongEnough(' '.repeat(12))).toBe(true);
  });
});
