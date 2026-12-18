import { describe, expect, it } from 'vitest';
import { challengeTtlMs, createChallenges, type ChallengeBinding } from './challenge.js';

// 通行密钥的 challenge（ADR-0034）：不记发出去的，验签名和有效期，只记用过的

const login: ChallengeBinding = { purpose: 'login', rpId: 'luoli.example.com' };

function clocked() {
  let now = Date.parse('2026-12-18T08:00:00.000Z');
  return {
    challenges: createChallenges(() => now),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('challenge', () => {
  it('5 分钟内有效，到 5 分钟整过期', () => {
    const { challenges, advance } = clocked();
    const value = challenges.issue(login);

    advance(challengeTtlMs - 1);
    expect(challenges.check(value, login)).toBe('ok');
    advance(1);
    expect(challenges.check(value, login)).toBe('expired');
  });

  it('绑的东西差一样都对不上：用途、站点、登录', () => {
    const { challenges } = clocked();
    const add: ChallengeBinding = { purpose: 'add', rpId: 'luoli.example.com', owner: 'a' };
    const value = challenges.issue(add);

    expect(challenges.check(value, add)).toBe('ok');
    expect(challenges.check(value, { ...add, purpose: 'login' })).toBe('unknown');
    expect(challenges.check(value, { ...add, rpId: 'localhost' })).toBe('unknown');
    expect(challenges.check(value, { ...add, owner: 'b' })).toBe('unknown');
    expect(challenges.check(value, { purpose: 'add', rpId: 'luoli.example.com' })).toBe('unknown');
  });

  it('改了字节、长短不对、不是 base64url 的都认不出', () => {
    const { challenges } = clocked();
    const value = challenges.issue(login);
    const bytes = Buffer.from(value, 'base64url');
    bytes[20] = bytes[20]! ^ 1;

    expect(challenges.check(bytes.toString('base64url'), login)).toBe('unknown');
    expect(challenges.check(value.slice(0, -4), login)).toBe('unknown');
    expect(challenges.check(`${value}AAAA`, login)).toBe('unknown');
    expect(challenges.check(`${value.slice(0, -1)}+`, login)).toBe('unknown');
    expect(challenges.check('', login)).toBe('unknown');
  });

  it('用过的不收，换一种 base64url 的写法（末位多出的两位）也不收；没用的照常', () => {
    const { challenges } = clocked();
    const value = challenges.issue(login);
    const other = challenges.issue(login);

    challenges.spend(value);

    expect(challenges.check(value, login)).toBe('used');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(value.at(-1)!);
    const variant = `${value.slice(0, -1)}${alphabet[last ^ 1]}`;
    expect(Buffer.from(variant, 'base64url')).toEqual(Buffer.from(value, 'base64url'));
    expect(challenges.check(variant, login)).toBe('used');
    expect(challenges.check(other, login)).toBe('ok');
  });

  it('另起一份（重启）发的都认不出', () => {
    const value = clocked().challenges.issue(login);

    expect(clocked().challenges.check(value, login)).toBe('unknown');
  });

  it('发出时间比现在晚一分钟以上的不收（时钟回拨一点的照常）', () => {
    let now = Date.parse('2026-12-18T08:00:00.000Z');
    const challenges = createChallenges(() => now);
    const value = challenges.issue(login);

    now -= 59_000;
    expect(challenges.check(value, login)).toBe('ok');
    now -= 2_000;
    expect(challenges.check(value, login)).toBe('expired');
  });
});
