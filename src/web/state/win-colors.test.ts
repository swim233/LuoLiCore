import { describe, expect, it } from 'vitest';
import {
  compensatedMix,
  isBlueFamily,
  oklchOf,
  oklchToHex,
  topBarBg,
  winAccent,
} from './win-colors';

/* 窗口的颜色：强调色永远是部件定义里固定的颜色，状态色是各窗口配好的；
   顶栏选中的底：蓝系窗口在 OKLCH 里取实色，别的窗口是窗口色按份额掺透明（补偿） */

const HUES = {
  sessions: '#6fb6ff',
  now: '#9fb0ff',
  settings: '#b4bfe6',
  tasks: '#f29fd0',
  today: '#5eead4',
};
const BLUE_WINDOWS = ['sessions', 'now', 'settings'] as const;
const OTHER_WINDOWS = ['tasks', 'today'] as const;

function lum(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe('一个窗口用的颜色', () => {
  it('强调色是传进来的部件色，状态色是各窗口配好的（邻近色）', () => {
    expect(winAccent('sessions', HUES.sessions)).toEqual({ accent: '#6fb6ff', state: '#31cbee' });
    expect(winAccent('tasks', HUES.tasks).state).toBe('#d69afd');
    expect(winAccent('now', HUES.now).state).toBe('#71c4fe');
    expect(winAccent('settings', HUES.settings).state).toBe('#7ac4f3');
    expect(winAccent('tasks', '#123456').accent).toBe('#123456');
  });

  it('没有配状态色的部件（今日概况），状态色就是它的部件色', () => {
    expect(winAccent('today', HUES.today).state).toBe('#5eead4');
  });

  it('同一个窗口每次给同一个对象，换了颜色是新的（写进上下文的值不变，里面的浮层不重画）', () => {
    expect(winAccent('sessions', HUES.sessions)).toBe(winAccent('sessions', HUES.sessions));
    expect(winAccent('sessions', '#111111')).not.toBe(winAccent('sessions', HUES.sessions));
  });
});

describe('颜色换算', () => {
  it('十六进制到 OKLCH：蓝、粉、青绿落在各自的色相上', () => {
    expect(oklchOf('#6fb6ff')!.H).toBeGreaterThan(245);
    expect(oklchOf('#6fb6ff')!.H).toBeLessThan(255);
    expect(oklchOf('#f29fd0')!.H).toBeGreaterThan(335);
    expect(oklchOf('#f29fd0')!.H).toBeLessThan(350);
    expect(oklchOf('#5eead4')!.H).toBeGreaterThan(175);
    expect(oklchOf('#5eead4')!.H).toBeLessThan(188);
    expect(oklchOf('nope')).toBeNull();
    expect(oklchOf('#fff')).toBeNull();
  });

  it('来回换算：色域里的颜色换过去再换回来基本不变；色度太大装不进色域时保持亮度和色相、降到刚好装得下', () => {
    for (const hex of Object.values(HUES)) {
      const back = oklchToHex(oklchOf(hex)!);
      for (const i of [1, 3, 5]) {
        expect(
          Math.abs(parseInt(back.slice(i, i + 2), 16) - parseInt(hex.slice(i, i + 2), 16)),
        ).toBeLessThanOrEqual(1);
      }
    }
    const wild = oklchToHex({ L: 0.6, C: 0.6, H: 262 });
    expect(wild).toMatch(/^#[0-9a-f]{6}$/);
    const o = oklchOf(wild)!;
    expect(o.L).toBeGreaterThan(0.57);
    expect(o.L).toBeLessThan(0.63);
    expect(o.H).toBeGreaterThan(255);
    expect(o.H).toBeLessThan(269);
    expect(o.C).toBeLessThan(0.6);
  });
});

describe('顶栏选中的底', () => {
  it('补偿：和深底同色相的窗口色掺 30%，离 90 度以上的 15%，中间线性；颜色越近份额越大', () => {
    expect(compensatedMix(HUES.now)).toBe(30);
    expect(compensatedMix(HUES.settings)).toBe(30);
    expect(compensatedMix(HUES.today)).toBe(15);
    expect(compensatedMix(HUES.sessions)).toBeGreaterThan(compensatedMix(HUES.tasks));
    expect(compensatedMix(HUES.tasks)).toBeGreaterThanOrEqual(15);
    expect(compensatedMix(HUES.sessions)).toBeLessThan(30);
    expect(compensatedMix('red')).toBe(15);
  });

  it('蓝系是色相在 200–300 度的窗口色：会话、此刻、设置，不含任务的粉和今日概况的青绿', () => {
    for (const id of BLUE_WINDOWS) expect(isBlueFamily(HUES[id])).toBe(true);
    for (const id of OTHER_WINDOWS) expect(isBlueFamily(HUES[id])).toBe(false);
  });

  it('蓝系取 OKLCH 里的实色，三个窗口各是定下来的颜色', () => {
    expect(topBarBg(HUES.sessions)).toBe('#345790');
    expect(topBarBg(HUES.now)).toBe('#49538b');
    expect(topBarBg(HUES.settings)).toBe('#4f5772');
  });

  it('任务的粉、今日概况的青绿是窗口色按补偿的份额掺透明', () => {
    for (const id of OTHER_WINDOWS) {
      expect(topBarBg(HUES[id])).toBe(
        `color-mix(in srgb, ${HUES[id]} ${compensatedMix(HUES[id])}%, transparent)`,
      );
    }
  });

  it('蓝系的底比掺透明亮、色度高（会话从暗而灰的 #20344c 到一眼看得出是蓝），白字压在上面仍读得清（对比度 6 以上）', () => {
    /* 掺透明的做法叠在顶栏深底上实际的颜色：窗口色按份额和深底混 */
    const base = [4, 6, 13];
    const over = (hex: string, p: number) =>
      '#' +
      [1, 3, 5]
        .map((i, k) =>
          Math.round(parseInt(hex.slice(i, i + 2), 16) * p + base[k]! * (1 - p))
            .toString(16)
            .padStart(2, '0'),
        )
        .join('');
    for (const id of BLUE_WINDOWS) {
      const bg = topBarBg(HUES[id])!;
      const mixed = oklchOf(over(HUES[id], compensatedMix(HUES[id]) / 100))!;
      const now = oklchOf(bg)!;
      expect(now.L).toBeGreaterThan(mixed.L);
      expect(now.C).toBeGreaterThan(mixed.C);
      expect(contrast('#f6f8fb', bg), id).toBeGreaterThan(6);
    }
  });

  it('会话的色相往纯蓝（262 度）挪一点（250 到 260 度）；此刻、设置本来就在纯蓝上面，色相不动', () => {
    const h = (id: keyof typeof HUES) => oklchOf(topBarBg(HUES[id])!)!.H;
    const sessions = oklchOf(HUES.sessions)!.H;
    expect(h('sessions')).toBeGreaterThan(sessions + 6);
    expect(h('sessions')).toBeLessThan(262.5);
    expect(Math.abs(h('now') - oklchOf(HUES.now)!.H)).toBeLessThan(2);
    expect(Math.abs(h('settings') - oklchOf(HUES.settings)!.H)).toBeLessThan(2);
  });

  it('不是 6 位十六进制颜色时不算（用全局强调色的 15%）', () => {
    expect(topBarBg('')).toBeUndefined();
    expect(topBarBg('red')).toBeUndefined();
  });
});
