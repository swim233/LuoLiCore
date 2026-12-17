import { createContext, useContext, useMemo } from 'react';
import type { CSSProperties, ReactNode } from 'react';

/* 换强调色（样式在 tokens.css 的「换强调色」）：在一个元素上写 accentStyle(…) 给出的变量、再加类 ACCENT_SCOPE，
   它里面的东西就都用这个强调色和状态色，包括由强调色算出来的几个变量（选中的底、选中的按钮的底、自己的气泡的底）。
   字（--ll-on-accent）不换，一直是深色：换成的强调色都得是浅色。

   浮层（选择框的下拉、菜单、弹出框、对话框、确认对话框）画在页面最外层，继承不到窗口上的变量。办法是用 React 的上下文：
   窗口那一层用 <AccentProvider value=…> 包住里面的内容，浮层从上下文里取到打开它的地方的颜色，自己的最外层元素上写同样的变量和类（useAccentAttrs）。
   上下文是跟着组件树走的，不是跟着 DOM 走的，所以浮层挪到 <body> 下面也取得到；嵌套的浮层（对话框里的选择框）同样。
   不在上下文里（没有 AccentProvider）时浮层什么都不写，用全局的强调色。提示气泡和提示条不跟：它们不属于哪个窗口。

   什么时候用强调色、什么时候用状态色：强调色是「点中的、能操作的」（选中的底、按钮、开关、链接、聚焦的框），随窗口换；
   状态色是「现在是什么情况」（条件成立、未保存、正在请求、等待合并），Tag、Dot、Spinner 的 tone="state" 用它。两个要分开：
   一个窗口的强调色是窗口的颜色，用在每个控件上，状态得另有一种颜色才看得出来。没给状态色时同强调色。 */

export interface Accent {
  /** 强调色：任何 CSS 颜色。要是浅色（字是深色的） */
  accent: string;
  /** 状态色：不写是同强调色 */
  state?: string;
}

/** 写在换了强调色的那一层元素上的类名（tokens.css 里在这一层重新算由强调色算出来的变量） */
export const ACCENT_SCOPE = 'll-accent-scope';

/** 要写在那一层元素上的变量（行内样式） */
export function accentStyle(a: Accent): CSSProperties {
  return { '--ll-accent': a.accent, '--ll-state': a.state ?? a.accent } as CSSProperties;
}

/** 一个元素要加的类名和变量：给了颜色就是上面两样，不给（null）是空的（不换，用全局的） */
export function accentAttrs(a: Accent | null): { className?: string; style?: CSSProperties } {
  return a ? { className: ACCENT_SCOPE, style: accentStyle(a) } : {};
}

const AccentCtx = createContext<Accent | null>(null);

/** 窗口那一层包住里面的内容：里面的浮层用 value 的颜色。value 为 null 是不换（用全局的） */
export function AccentProvider({ value, children }: { value: Accent | null; children: ReactNode }) {
  return <AccentCtx.Provider value={value}>{children}</AccentCtx.Provider>;
}

/** 此刻所在的窗口的强调色、状态色（没有 AccentProvider 或没换是 null） */
export function useAccent(): Accent | null {
  return useContext(AccentCtx);
}

/** 浮层的最外层元素（Positioner、对话框的视口）上要加的类名和变量：用打开它的地方的强调色、状态色；没换时是空的 */
export function useAccentAttrs(): { className?: string; style?: CSSProperties } {
  const a = useContext(AccentCtx);
  const accent = a?.accent;
  const state = a?.state;
  return useMemo(() => accentAttrs(accent ? { accent, state } : null), [accent, state]);
}
