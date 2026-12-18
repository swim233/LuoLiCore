import { describe, expect, it } from 'vitest';
import { canCopyImage, needsPng } from './copy-image';

describe('复制图片', () => {
  it('只有 PNG 不用转，别的类型（JPEG、WebP、SVG、动图）都先转成 PNG，不分大小写', () => {
    expect(needsPng('image/png')).toBe(false);
    expect(needsPng('IMAGE/PNG')).toBe(false);
    expect(needsPng('image/jpeg')).toBe(true);
    expect(needsPng('image/webp')).toBe(true);
    expect(needsPng('image/svg+xml')).toBe(true);
    expect(needsPng('image/gif')).toBe(true);
    expect(needsPng('')).toBe(true);
  });

  it('没有浏览器（node 里）时不能复制，也不抛错', () => {
    expect(canCopyImage()).toBe(false);
  });
});
