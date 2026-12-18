import { describe, expect, it } from 'vitest';
import { parsePicName, picName, picSvg } from './mock-pics';
import type { PicKind, PicSpec } from './mock-pics';

const KINDS: PicKind[] = ['grad', 'wide', 'tall', 'shot', 'tiny', 'sticker'];

describe('开发模式里的图', () => {
  it('名字里带着画什么：编出来的名字能原样读回来，图上的字含中文也行', () => {
    for (const kind of KINDS) {
      const spec: PicSpec = { kind, h1: 215, h2: 28, w: 1600, h: 1000, label: '湖边傍晚 – lake' };
      expect(parsePicName(picName(spec))).toEqual(spec);
    }
  });

  it('不是这种名字的认不出来', () => {
    expect(parsePicName('mock-img-10-20-640x480.svg')).toBeNull();
    expect(parsePicName('mock-pic-grad-1-2-3x4-%%%.svg')).toBeNull();
    expect(parsePicName('cat.jpg')).toBeNull();
  });

  it('每一种都画得出带宽高的 SVG，图上的字进到画里', () => {
    for (const kind of KINDS) {
      const svg = picSvg({ kind, h1: 200, h2: 40, w: 640, h: 480, label: '标签文字' });
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).toContain('width="640"');
      expect(svg).toContain('height="480"');
      expect(svg).toContain('标签文字');
    }
  });

  it('图上的字里的尖括号不会弄坏 SVG', () => {
    const svg = picSvg({ kind: 'grad', h1: 1, h2: 2, w: 100, h: 100, label: '<b>&x' });
    expect(svg).not.toContain('<b>');
  });
});
