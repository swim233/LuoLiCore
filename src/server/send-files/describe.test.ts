import { describe, expect, it } from 'vitest';
import { formatSize } from './describe.js';

describe('大小的写法', () => {
  it('不到 1 KB 写 B；不到 10 KB 带一位小数；不到 1 MB 取整的 KB；再大写 MB，一位小数；KB、MB 末尾的 .0 都去掉', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(860)).toBe('860 B');
    expect(formatSize(1023)).toBe('1023 B');
    expect(formatSize(1024)).toBe('1 KB');
    expect(formatSize(3277)).toBe('3.2 KB');
    expect(formatSize(3072)).toBe('3 KB');
    // 3.04 KB：一位小数是 3.0，去掉 .0
    expect(formatSize(Math.round(3.04 * 1024))).toBe('3 KB');
    expect(formatSize(Math.round(9.94 * 1024))).toBe('9.9 KB');
    expect(formatSize(10 * 1024)).toBe('10 KB');
    expect(formatSize(220 * 1024 + 300)).toBe('220 KB');
    expect(formatSize(1024 * 1024)).toBe('1 MB');
    expect(formatSize(Math.round(12.4 * 1024 * 1024))).toBe('12.4 MB');
    expect(formatSize(3 * 1024 * 1024)).toBe('3 MB');
    expect(formatSize(50 * 1024 * 1024)).toBe('50 MB');
  });
});
