import { describe, expect, it } from 'vitest';
import { litSkyStyle, mixRGB, parseRGB, retarget, saturate, saturateMatrix } from './winSky';

const apply = (m: number[], c: [number, number, number]) =>
  [0, 3, 6].map((i) => m[i] * c[0] + m[i + 1] * c[1] + m[i + 2] * c[2]);

describe('saturateMatrix：CSS saturate(s) 的颜色矩阵', () => {
  it('s = 1 不改颜色', () => {
    const out = apply(saturateMatrix(1), [96, 82, 200]);
    expect(out[0]).toBeCloseTo(96, 9);
    expect(out[1]).toBeCloseTo(82, 9);
    expect(out[2]).toBeCloseTo(200, 9);
  });

  it('s = 0 变成灰色：三个通道都是亮度', () => {
    const [r, g, b] = apply(saturateMatrix(0), [96, 82, 200]);
    const lum = 0.213 * 96 + 0.715 * 82 + 0.072 * 200;
    expect(r).toBeCloseTo(lum, 9);
    expect(g).toBeCloseTo(lum, 9);
    expect(b).toBeCloseTo(lum, 9);
  });

  it('灰色和白色不受影响（每行的和是 1）：糊好的星点是白的，饱和度不改它', () => {
    for (const s of [0.5, 1.3, 2]) {
      const out = apply(saturateMatrix(s), [255, 255, 255]);
      for (const v of out) expect(v).toBeCloseTo(255, 9);
      const grey = apply(saturateMatrix(s), [40, 40, 40]);
      for (const v of grey) expect(v).toBeCloseTo(40, 9);
    }
  });

  it('s = 1.3：偏紫的颜色更紫（蓝通道涨、绿通道降），和规范里的系数一致', () => {
    const m = saturateMatrix(1.3);
    expect(m[0]).toBeCloseTo(1.2361, 4);
    expect(m[1]).toBeCloseTo(-0.2145, 4);
    expect(m[2]).toBeCloseTo(-0.0216, 4);
    expect(m[3]).toBeCloseTo(-0.0639, 4);
    expect(m[4]).toBeCloseTo(1.0855, 4);
    expect(m[8]).toBeCloseTo(1.2784, 4);
    const [r, g, b] = apply(m, [96, 82, 200]);
    expect(b).toBeGreaterThan(200);
    expect(g).toBeLessThan(82 + 5);
    expect(r).toBeGreaterThan(0);
  });
});

describe('parseRGB：getComputedStyle 给出的颜色', () => {
  it('认 rgb()、rgba()、color(srgb …)、六位十六进制', () => {
    expect(parseRGB('rgb(15, 20, 50)')).toEqual([15, 20, 50]);
    expect(parseRGB('rgba(15, 20, 50, 0.5)')).toEqual([15, 20, 50]);
    const c = parseRGB('color(srgb 0.0588 0.0784 0.1961)')!;
    expect(c[0]).toBeCloseTo(15, 0);
    expect(c[1]).toBeCloseTo(20, 0);
    expect(c[2]).toBeCloseTo(50, 0);
    expect(parseRGB('#0f1432')).toEqual([15, 20, 50]);
  });
  it('认不出的返回 null', () => {
    expect(parseRGB('')).toBeNull();
    expect(parseRGB('var(--x)')).toBeNull();
  });
});

describe('mixRGB', () => {
  it('t 是第一个颜色占的比例', () => {
    expect(mixRGB([100, 0, 0], [0, 100, 0], 1)).toEqual([100, 0, 0]);
    expect(mixRGB([100, 0, 0], [0, 100, 0], 0.25)).toEqual([25, 75, 0]);
  });
});

describe('litSkyStyle：照光面画气泡里垫的背景', () => {
  const base: [number, number, number] = [15, 20, 50];
  const orb = (cx: number, cy: number, d: number, alpha: number) => ({
    cx,
    cy,
    d,
    alpha,
    rgb: [160, 140, 250] as [number, number, number],
  });

  it('底色先做 saturate，没有光时只有底色', () => {
    const s = litSkyStyle(base, []);
    const c = saturate(base).map(Math.round);
    expect(s.color).toBe(`rgb(${c.join(', ')})`);
    expect(s.image).toBe('');
  });

  it('每团光一层径向渐变：后面的盖在前面上面，位置按「圆心减半径」再加窗口的位移', () => {
    const s = litSkyStyle(base, [orb(100, 50, 500, 0.15), orb(300, 80, 340, 0.06)]);
    expect(s.image.match(/radial-gradient/g)).toHaveLength(2);
    expect(s.size).toBe('340px 340px, 500px 500px');
    expect(s.position).toBe(
      'calc(var(--sk-x) + 130px) calc(var(--sk-y) + -90px), calc(var(--sk-x) + -150px) calc(var(--sk-y) + -200px)',
    );
  });

  it('圆心的不透明度是 44% 乘整团的不透明度，往外落到 0；渐变里没有 var()', () => {
    const s = litSkyStyle(base, [orb(0, 0, 500, 0.15)]);
    const alphas = [...s.image.matchAll(/rgba\([^)]*, ([\d.]+)\) (\d+)%/g)].map((m) => +m[1]);
    expect(alphas).toHaveLength(11);
    expect(alphas[0]).toBeCloseTo(0.44 * 0.15, 4);
    expect(alphas[10]).toBe(0);
    for (let i = 1; i < alphas.length; i++) expect(alphas[i]).toBeLessThanOrEqual(alphas[i - 1]);
    expect(s.image).not.toContain('var(');
  });
});

describe('retarget：整层光的放大倍数换了以后一团光在哪里', () => {
  const orb = { cx: 100, cy: 80, d: 200, alpha: 0.1, rgb: [1, 2, 3] as [number, number, number] };
  it('倍数不变就原样', () => {
    expect(retarget(orb, 1.2, 1.2, 0, 0)).toEqual(orb);
  });
  it('以不动点为中心整体放大：圆心到不动点的距离、直径都乘同一个比', () => {
    const r = retarget(orb, 1, 1.5, 0, 0);
    expect(r).toMatchObject({ cx: 150, cy: 120, d: 300, alpha: 0.1 });
  });
  it('不动点不是原点时也成立；放大回 1 倍是反过来', () => {
    const big = retarget(orb, 1, 1.5, 40, 20);
    expect(big.cx).toBeCloseTo(40 + 60 * 1.5, 9);
    expect(big.cy).toBeCloseTo(20 + 60 * 1.5, 9);
    const back = retarget(big, 1.5, 1, 40, 20);
    expect(back.cx).toBeCloseTo(orb.cx, 9);
    expect(back.d).toBeCloseTo(orb.d, 9);
  });
});
