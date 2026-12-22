import { PART_HUES } from '../data/part-hues';

/* 大舞台的光面（shell/DemoStage.tsx）：这一页的光是什么颜色、多亮、多大。纯函数，有测试。
   参数都集中在这个文件里，用户看过整体要调的话调这里：
   - STAGE_LIT：光的圆心（左上角）、亮度（面板小卡片是 0.42，舞台比卡片大得多，所以高一些）、倍数怎么算；
   - CATEGORY_HUE：没写 glow 的页按类别取的颜色（面板六个部件的颜色）；
   - 「全部状态」里小舞台的光面（不挪）和暗底（plain）的颜色在样式里，分别是 showcase.css 的 .sc-stage.is-lit 和 shell.css 的 --sh-stage-plain */
export const STAGE_LIT = {
  x: '0%',
  y: '0%',
  /** 亮度：整层光的不透明度系数，再乘这一页的强弱（glow 的透明度折出来的） */
  bright: 0.55,
  /** 光的大小倍数 = 舞台的宽 ÷ 340（面板小卡片的宽）× 这个数 */
  scaleK: 0.8,
  scaleMin: 1.2,
  scaleMax: 3.2,
  /** 强弱的上下限：glow 的透明度 0.3 算 1 倍 */
  strengthMin: 0.4,
  strengthMax: 1.5,
} as const;

/** 没写 glow 的页按类别取色：类别 id 对着 entries.tsx 里的类别，取面板几个部件的颜色 */
export const CATEGORY_HUE: Readonly<Record<string, string>> = {
  controls: PART_HUES.now,
  forms: PART_HUES.settings,
  overlay: PART_HUES.conversation,
  scroll: PART_HUES.sessions,
  chat: PART_HUES.tasks,
  fx: PART_HUES.stats,
  layout: PART_HUES.sessions,
};
export const FALLBACK_HUE = PART_HUES.now;

/* 页面定义里的 glow 是带透明度的 rgba（透明度同时是强弱：开关没开 0.12，开了 0.42），光面的光要不带透明度的颜色。
   拆成两样：颜色去掉透明度，透明度折成强弱；认不出的写法原样当颜色、强弱 1 倍 */
const RGBA = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/;
export function litColor(glow: string): { hue: string; strength: number } {
  const m = RGBA.exec(glow.trim());
  if (!m) return { hue: glow, strength: 1 };
  const alpha = m[4] === undefined ? 1 : Number(m[4]);
  const strength = Math.min(STAGE_LIT.strengthMax, Math.max(STAGE_LIT.strengthMin, alpha / 0.3));
  return { hue: `rgb(${m[1]}, ${m[2]}, ${m[3]})`, strength };
}

/** 光的大小倍数：量舞台的布局宽度（不含顶栏缩放），限在上下限之间；宽度不是有限的数时取下限 */
export function litScale(width: number): number {
  const v = (width / 340) * STAGE_LIT.scaleK;
  return Number.isFinite(v)
    ? Math.min(STAGE_LIT.scaleMax, Math.max(STAGE_LIT.scaleMin, v))
    : STAGE_LIT.scaleMin;
}

/** 这一页的光：颜色和亮度。写了 glow 的取 glow 的颜色和强弱，没写的按类别取色、强弱 1 倍 */
export function stageLight(
  glow: string | undefined,
  category: string | undefined,
): { hue: string; bright: number } {
  const { hue, strength } = glow
    ? litColor(glow)
    : { hue: CATEGORY_HUE[category ?? ''] ?? FALLBACK_HUE, strength: 1 };
  return { hue, bright: STAGE_LIT.bright * strength };
}
