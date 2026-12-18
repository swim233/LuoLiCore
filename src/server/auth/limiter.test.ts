import { describe, expect, it } from 'vitest';
import { createLimiter, sourceOf } from './limiter.js';

// 密码登录的失败限速（ADR-0034）的数：同一 IP 15 分钟内错 5 次锁 15 分钟；合计 1 小时内错 20 次停 1 小时

const minute = 60_000;

function setup() {
  const clock = { now: Date.parse('2026-12-18T08:00:00.000Z') };
  const limiter = createLimiter(() => clock.now);
  return { limiter, clock, advance: (ms: number) => (clock.now += ms) };
}

describe('同一 IP', () => {
  it('15 分钟内错 5 次：第 5 次那一刻锁 15 分钟，到时解除；别的 IP 不受影响', () => {
    const { limiter, clock, advance } = setup();

    for (let i = 0; i < 4; i++) {
      expect(limiter.fail('203.0.113.5')).toEqual({});
      advance(minute);
    }
    expect(limiter.check('203.0.113.5')).toBeUndefined();
    const fifth = clock.now;
    expect(limiter.fail('203.0.113.5')).toEqual({ locked: new Date(fifth + 15 * minute) });

    expect(limiter.check('203.0.113.5')).toEqual({
      reason: 'ip',
      until: new Date(fifth + 15 * minute),
    });
    expect(limiter.check('198.51.100.7')).toBeUndefined();
    advance(15 * minute - 1);
    expect(limiter.check('203.0.113.5')?.reason).toBe('ip');
    advance(1);
    expect(limiter.check('203.0.113.5')).toBeUndefined();
    // 解除以后重新数：再错 4 次不锁
    for (let i = 0; i < 4; i++) expect(limiter.fail('203.0.113.5')).toEqual({});
    expect(limiter.check('203.0.113.5')).toBeUndefined();
  });

  it('超过 15 分钟的不算：每 4 分钟错一次，一直锁不上', () => {
    const { limiter, advance } = setup();

    for (let i = 0; i < 12; i++) {
      expect(limiter.fail('203.0.113.5').locked).toBeUndefined();
      advance(4 * minute);
    }
    expect(limiter.check('203.0.113.5')).toBeUndefined();
  });

  it('密码对了清掉这个 IP 的计数', () => {
    const { limiter } = setup();

    for (let i = 0; i < 4; i++) limiter.fail('203.0.113.5');
    limiter.succeed('203.0.113.5');
    for (let i = 0; i < 4; i++) expect(limiter.fail('203.0.113.5')).toEqual({});
    expect(limiter.check('203.0.113.5')).toBeUndefined();
  });
});

describe('IPv6 按 /64 算一个来源', () => {
  it('同一个 /64 里换着地址错，合起来数；锁的是整个 /64，别的 /64 和 IPv4 不受影响', () => {
    const { limiter } = setup();

    const addresses = [
      '2001:db8:1:2::1',
      '2001:db8:1:2::2',
      '2001:0db8:0001:0002:ffff:ffff:ffff:ffff',
      '2001:DB8:1:2:0:0:0:abcd',
    ];
    for (const ip of addresses) expect(limiter.fail(ip)).toEqual({});
    expect(limiter.fail('2001:db8:1:2::5').locked).toBeDefined();

    expect(limiter.check('2001:db8:1:2:dead:beef::1')?.reason).toBe('ip');
    expect(limiter.check('2001:db8:1:3::1')).toBeUndefined();
    expect(limiter.check('203.0.113.5')).toBeUndefined();
  });

  it('密码对了清掉整个 /64 的计数', () => {
    const { limiter } = setup();

    for (let i = 1; i <= 4; i++) limiter.fail(`2001:db8:1:2::${i}`);
    limiter.succeed('2001:db8:1:2::99');
    for (let i = 1; i <= 4; i++) expect(limiter.fail(`2001:db8:1:2::${i}`)).toEqual({});
  });

  it('来源的写法：压缩、前导零、大小写、区域、末尾写成 IPv4 的都认成同一个；IPv4 照原样', () => {
    for (const ip of [
      '2001:db8::1',
      '2001:0db8:0000:0000:0001::',
      '2001:DB8:0:0:ffff::1.2.3.4',
      '2001:db8::%eth0',
    ]) {
      expect(sourceOf(ip)).toBe('2001:db8:0:0::/64');
    }
    expect(sourceOf('::1')).toBe('0:0:0:0::/64');
    expect(sourceOf('fe80::1%wlan0')).toBe('fe80:0:0:0::/64');
    expect(sourceOf('203.0.113.5')).toBe('203.0.113.5');
  });
});

describe('所有来源合计', () => {
  it('1 小时内合计错 20 次：第 20 次那一刻停 1 小时，所有 IP 都挡住，到时解除', () => {
    const { limiter, clock, advance } = setup();

    // 20 个不同的 IP 各错一次：哪个 IP 都没锁
    for (let i = 1; i < 20; i++) {
      expect(limiter.fail(`198.51.100.${i}`)).toEqual({});
      advance(2 * minute);
    }
    const twentieth = clock.now;
    expect(limiter.fail('198.51.100.20')).toEqual({ paused: new Date(twentieth + 60 * minute) });

    for (const ip of ['198.51.100.1', '203.0.113.99']) {
      expect(limiter.check(ip)).toEqual({
        reason: 'total',
        until: new Date(twentieth + 60 * minute),
      });
    }
    advance(60 * minute);
    expect(limiter.check('203.0.113.99')).toBeUndefined();
  });

  it('超过 1 小时的不算；某个 IP 密码对了不清合计的计数', () => {
    const { limiter, advance } = setup();

    for (let i = 0; i < 19; i++) limiter.fail(`198.51.100.${i}`);
    advance(61 * minute);
    // 前 19 次都过了 1 小时
    for (let i = 0; i < 19; i++) expect(limiter.fail(`192.0.2.${i}`).paused).toBeUndefined();
    limiter.succeed('192.0.2.1');
    expect(limiter.fail('192.0.2.200').paused).toBeDefined();
  });

  it('同一次既锁了 IP 又停了合计时两样都报；合计那一道先看', () => {
    const { limiter, clock } = setup();

    for (let i = 0; i < 16; i++) limiter.fail(`198.51.100.${i}`);
    for (let i = 0; i < 3; i++) limiter.fail('203.0.113.5');
    const result = limiter.fail('203.0.113.5');
    // 这个 IP 才错了 4 次，不锁；合计到了 20
    expect(result).toEqual({ paused: new Date(clock.now + 60 * minute) });

    const both = setup();
    for (let i = 0; i < 15; i++) both.limiter.fail(`198.51.100.${i}`);
    for (let i = 0; i < 4; i++) both.limiter.fail('203.0.113.5');
    expect(both.limiter.fail('203.0.113.5')).toEqual({
      locked: new Date(both.clock.now + 15 * minute),
      paused: new Date(both.clock.now + 60 * minute),
    });
    expect(both.limiter.check('203.0.113.5')?.reason).toBe('total');
  });
});
