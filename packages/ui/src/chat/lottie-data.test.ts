import { describe, expect, it } from 'vitest';
import { gunzipLimited, parseLottie } from './lottie-data';

const gzipped = (text: string) =>
  new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));

const good = { w: 512, h: 512, fr: 60, ip: 0, op: 120, layers: [{ ty: 4 }] };
const parse = (patch: object) => parseLottie(JSON.stringify({ ...good, ...patch }));

describe('gunzipLimited', () => {
  it('上限以内原样解出', async () => {
    await expect(gunzipLimited(gzipped('贴纸'), 6)).resolves.toBe('贴纸');
  });
  it('超过上限抛错', async () => {
    await expect(gunzipLimited(gzipped('x'.repeat(1_000_000)), 1000)).rejects.toThrow();
  });
  it('不是 gzip 抛错', async () => {
    await expect(gunzipLimited(new Blob(['{}']).stream())).rejects.toThrow();
  });
});

describe('parseLottie', () => {
  it('收正常的数据', () => {
    expect(parse({})).toMatchObject(good);
    expect(parse({ assets: [{ id: 'a', layers: [] }] })).not.toBeNull();
    expect(parse({ assets: [{ p: 'data:image/png;base64,AA==', e: 1 }] })).not.toBeNull();
  });
  it.each(['不是 JSON', '[]', '1', 'null'])('不是对象的不收：%s', (text) => {
    expect(parseLottie(text)).toBeNull();
  });
  it.each([
    { layers: [] },
    { layers: {} },
    { w: 0 },
    { h: 100_000 },
    { w: '512' },
    { fr: 0 },
    { fr: 1000 },
    { op: 0 },
    { op: 1e9 },
    { ip: null },
    { assets: [{ u: 'https://example.com/', p: 'a.png' }] },
    { assets: [{ p: 'a.png' }] },
    { fonts: { list: [{ fPath: 'https://example.com/a.css' }] } },
  ])('不收 %j', (patch) => {
    expect(parse(patch)).toBeNull();
  });

  const times = <T>(n: number, v: T) => Array.from({ length: n }, () => v);
  it('预合成循环引用、层层翻倍都不收，也不真的展开', () => {
    const loop = [{ id: 'a', layers: [{ ty: 0, refId: 'a' }] }];
    expect(parse({ layers: [{ ty: 0, refId: 'a' }], assets: loop })).toBeNull();
    const assets = Array.from({ length: 60 }, (_, i) => ({
      id: `c${i}`,
      layers: i < 59 ? times(2, { ty: 0, refId: `c${i + 1}` }) : [{ ty: 4 }],
    }));
    expect(parse({ layers: [{ ty: 0, refId: 'c0' }], assets })).toBeNull();
  });
  it('同一个预合成引用几次照收', () => {
    const assets = [{ id: 'a', layers: [{ ty: 4 }] }];
    expect(parse({ layers: times(100, { ty: 0, refId: 'a' }), assets })).not.toBeNull();
  });
  it('预合成复制的总量到上限为止', () => {
    const assets = [{ id: 'a', layers: [{ ty: 4, nm: 'x'.repeat(1_000_000) }] }];
    expect(parse({ layers: times(30, { ty: 0, refId: 'a' }), assets })).not.toBeNull();
    expect(parse({ layers: times(40, { ty: 0, refId: 'a' }), assets })).toBeNull();
  });
  it('轨道蒙版层太多不收', () => {
    const matted = (n: number) => parse({ layers: times(n, { ty: 4, tt: 1 }) });
    expect(matted(100)).not.toBeNull();
    expect(matted(200)).toBeNull();
  });
  it('插槽不收', () => {
    expect(parse({ slots: { a: { p: {} } } })).toBeNull();
  });

  const image = { u: 'https://example.com/', p: 'a.png' };
  it.each([
    { assets: { 0: image, length: 1 } },
    { fonts: { list: { 0: { fPath: 'https://example.com/a.css' }, length: 1 } } },
    { layers: [{ ty: 4, shapes: { 0: { ty: 'fl' }, length: 1 } }] },
    { assets: [{ id: 'a', layers: { 0: { ty: 4 }, length: 1 } }] },
  ])('该是数组的地方给像数组的对象不收 %j', (patch) => {
    expect(parse(patch)).toBeNull();
  });
});
