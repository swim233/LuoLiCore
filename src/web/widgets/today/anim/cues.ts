import { easeInOutCubic, easeOutCubic, easeOutQuad } from './ease';
import type { Ease } from './ease';

/* 今日概况入场和更新的时间表：所有的数（毫秒、曲线）都在这一个文件里，纯逻辑。
   一个 Cue 是入场时一个东西怎么走：从入场开始起等 delay，走 dur，曲线 ease。Upd 是更新（新数据来了）时从当前值走到新值怎么走。
   slow 是调试用的放慢倍数（地址上的 ?slow=N，见 lib/debug.ts），所有的时间都乘它，逐帧看的时候用。 */
export interface Cue {
  delay: number;
  dur: number;
  ease: Ease;
}
export interface Upd {
  dur: number;
  ease: Ease;
}

export interface Timeline {
  /** 读数格：数字滚、格子下面那一道条 */
  cell: { count: Cue; bar: Cue };
  /** 卡片的图：第 j 根（共 m 根）长到该有的高度 */
  tick(j: number, m: number): Cue;
  /** 全屏的曲线：从左往右画到「现在」（面跟着线头露出来）、「现在」那一点出现、光圈扩一下。卡片用不到，是直接到位 */
  draw: Cue;
  dot: Cue;
  burst: Cue;
  /** 右上角的小标签出现 */
  tags: Cue;
  /** token 按用途：横条的各段伸长，下面各行的数滚 */
  use: { seg: Cue; count: Cue };
  /** 排行的一行：细条伸长、数滚 */
  rank: { bar: Cue; count: Cue };
  /** 更新（新数据来了） */
  upd: { num: Upd; bar: Upd; chart: Upd };
}

/** 直接到位（不走） */
export const NOW: Cue = { delay: 0, dur: 0, ease: easeOutCubic };

/* 各块的起点（毫秒）：读数格 0，图 20，token 按用途 40，排行（全屏是右栏，和图同时；卡片在图下面）全屏 20、卡片 40，各块最多错开 40 毫秒 */
const CHART_AT = 20;
const USE_AT = 40;
/* 卡片的竖条一根接一根长：整排从第一根起到最后一根起，总共错开这么久（每小时一根时每根 12 毫秒、一共 24 根），根数多了每根错得更密，总时长不变；每根长 0.6 秒 */
const TICK_SPREAD = 12 * 24;
const TICK_DUR = 600;
/* 全屏的曲线从左往右画到「现在」的时长 */
const DRAW_DUR = 1200;

/** 一个窗口（桌面卡片或全屏）的时间表。约 1 秒，各块几乎同时开始，数字 1 秒、曲线比库的 EASE_OUT 平均。
    全屏的曲线（用户定的）：线从左往右画到「现在」，面跟着线头露出来，到了那一点出现、光圈扩一下，小标签再淡入，画之前没有停顿。 */
export function timeline(surface: 'card' | 'full', slow = 1): Timeline {
  const full = surface === 'full';
  const cue = (delay: number, dur: number, ease: Ease): Cue => ({
    delay: delay * slow,
    dur: dur * slow,
    ease,
  });
  const upd = (dur: number, ease: Ease): Upd => ({ dur: dur * slow, ease });
  const rankAt = full ? 20 : 40;
  return {
    cell: { count: cue(0, 1000, easeOutQuad), bar: cue(0, 1000, easeOutQuad) },
    tick: (j, m) => (full ? NOW : cue(CHART_AT + (j * TICK_SPREAD) / m, TICK_DUR, easeOutCubic)),
    draw: full ? cue(CHART_AT, DRAW_DUR, easeInOutCubic) : NOW,
    dot: full
      ? cue(CHART_AT + DRAW_DUR, 280, easeOutCubic)
      : cue(CHART_AT + TICK_DUR, 300, easeOutCubic),
    burst: full ? cue(CHART_AT + DRAW_DUR, 600, easeOutCubic) : NOW,
    tags: full
      ? cue(CHART_AT + DRAW_DUR + 200, 300, easeOutCubic)
      : cue(CHART_AT + TICK_DUR, 300, easeOutCubic),
    use: { seg: cue(USE_AT, 900, easeOutCubic), count: cue(USE_AT, 1000, easeOutQuad) },
    rank: { bar: cue(rankAt, 900, easeOutCubic), count: cue(rankAt, 1000, easeOutQuad) },
    upd: { num: upd(700, easeOutQuad), bar: upd(700, easeOutCubic), chart: upd(600, easeOutCubic) },
  };
}
