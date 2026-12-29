import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseTime } from './time.js';

// 固定本机时区：本机时区的写法按东八区算
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const now = new Date('2026-11-04T10:00:00.000Z');
const iso = (text: string) => parseTime(text, now)?.toISOString();

describe('时间的写法', () => {
  it('日期加时间（空格或 T，可带秒）：本机时区', () => {
    expect(iso('2026-11-03 18:00')).toBe('2026-11-03T10:00:00.000Z');
    expect(iso('2026-11-03T18:00')).toBe('2026-11-03T10:00:00.000Z');
    expect(iso('2026-11-03 18:00:30')).toBe('2026-11-03T10:00:30.000Z');
    expect(iso('2026-11-03T00:00:00')).toBe('2026-11-02T16:00:00.000Z');
  });

  it('相对时间：从现在往前推', () => {
    expect(iso('30m')).toBe('2026-11-04T09:30:00.000Z');
    expect(iso('3h')).toBe('2026-11-04T07:00:00.000Z');
    expect(iso('2d')).toBe('2026-11-02T10:00:00.000Z');
    expect(iso('0m')).toBe(now.toISOString());
  });
});
