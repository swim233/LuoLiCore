import type { ComponentType, ReactNode } from 'react';
import type { BusEventName, BusEvents } from '../model/bus';

/* 全屏时带给部件的参数：会话里要选中哪个会话；memory：进去以后（形变结束）把这个会话的记忆弹出框打开
   （会话卡片宽而矮、放不下弹出框时，点「N 条记忆」直接进全屏，见 widgets/sessions/MemoryEntry.tsx） */
export interface FullParams {
  convId?: string;
  memory?: boolean;
}

/* 部件注册表：新增部件 = 注册一个定义。桌面、胶囊栏、全屏图标条、收纳盒都自动适配 */
export type SizeKey = '1x1' | '2x1' | '1x2' | '2x2' | 'full';
export interface WidgetHandle {
  id: string;
  /** 订阅总线事件（部件卸载时自动取消） */
  on<K extends BusEventName>(type: K, fn: (payload: BusEvents[K]) => void): void;
  /** 光亮一下（'stream'）或红色脉冲（'error'） */
  flash(kind: 'stream' | 'error'): void;
  openFull(targetId?: string, params?: FullParams): void;
  readonly isFull: boolean;
  /** 等这个部件自己的形变（从胶囊展开、打开全屏、全屏里切换）结束以后再调 fn；现在没有形变就马上调。返回取消函数。
      形变期间看到的是挂上那一刻的画面（桌面上是冻结的副本），数字滚动这类一次性的入场动画要等它结束才开始，用户才看得到整段 */
  afterMorph(fn: () => void): () => void;
}
/* 形态：部件在桌面上的样子，按它实际占的格子分两种（外壳在 WidgetWindow 里算，`formOf`）：
   small 是 1 列 × 1 行，以看为主（主视觉和几行摘要，不滚动）；large 是别的所有档（主视觉在上，下面是能滚动、能操作的内容，按宽高自己排）。
   看的是排好以后实际占的格子：窗口窄了、列数少了以后被收窄的也照实际的算。全屏视图不分形态。 */
export type Form = 'small' | 'large';
export interface ViewProps {
  mode: 'normal' | 'full';
  /** 形态。只在桌面上的普通视图（mode === 'normal'）里有意义，全屏视图不看它（外壳传 'large'）。
      同一个值也写在卡片上：.w-card 的 data-form="small" | "large"，样式里按它分；large 的内容怎么排按卡片的宽高查询（容器查询，见 styles/today.css 的写法），不按尺寸的名字 */
  form: Form;
  params: FullParams;
  handle: WidgetHandle;
}
export interface LitSpec {
  hue: string;
  x: string;
  y: string;
  /** 大的一团挪一个来回的时长，如 '11s' */
  period: string;
  delay: string;
}
export interface WidgetDef {
  id: string;
  name: string;
  /** 18×18 的线条图标 */
  icon: ReactNode;
  defaultSize: SizeKey;
  /** 光面：部件色、两团光的圆心（百分比，相对卡片）、大的一团挪一个来回的秒数和延迟（各部件错开，延迟为负是从中途开始） */
  lit: LitSpec;
  /** 这些总线事件会让缩略文字（thumb、sub）和部件色（litHue）重算；另外每 30 秒重算一次 */
  refreshOn?: BusEventName[];
  /** 此刻该用的部件色（跟着状态变，如「此刻」回复中是金、出错是红）。不写就一直用 lit.hue。
      外壳在部件刷新（refreshOn）时重新取，桌面卡片、胶囊、全屏窗口、「此刻」的小窗、消失时的空壳都用它；
      换色时窗口上的 --ll-lit-hue（光、点、细线、外阴影）过渡 0.9 秒（app.css），形变的副本取复制那一刻的颜色；
      内容里用部件色的地方读 --w-hue（不过渡，换了就是新颜色，见 WidgetWindow） */
  litHue?(): string;
  /** 订阅事件、放特效等副作用；返回的函数在部件被移除时调用 */
  init?(w: WidgetHandle): void | (() => void);
  /** 缩略（胶囊）右边那一行字，可以带 <em>（金色）。不在桌面上的部件（「此刻」）没有 */
  thumb?(): ReactNode;
  /** 普通和全屏的标题栏里，标题旁边的小字；form 是卡片当前的形态，full 为真是全屏的标题栏（form 也传 'large'）。
      卡片的某种形态里不想出小字的返回空字符串（全屏不受形态影响，照旧写） */
  sub?(form: Form, full: boolean): string;
  /** 桌面卡片的标题栏右上角，放在「缩小」「全屏」前面的按钮（如「对话」大形态里的「新对话」）；返回 null 就没有。
      只在卡片里画，全屏的标题栏不画。用库的图标钮，带 w-ib 类（和缩小、全屏同一套悬停动作），要一直在的再加 is-on（平时淡一点、入场变亮） */
  headBtns?(form: Form): ReactNode;
  /** 桌面卡片的标题栏里，小字后面的一枚小标签（如「会话」有未读时的「6 条未读」）；返回 null 就没有。
      只在卡片（普通视图）里画，全屏的标题栏不画；form 是卡片当前的形态。数据变了靠 refreshOn 重算 */
  headTag?(form: Form): ReactNode;
  /** 小形态的卡片上点一下进全屏（外壳统一做：点在不是按钮、链接、输入框的地方，鼠标指针跟着变，整理模式里不触发，拖动不算点）之前先做的事，如「设置」先选好进哪个分组 */
  beforeCardOpen?(): void;
  /** 普通（'normal'）或全屏（'full'）的内容。普通视图只在部件以卡片形式显示在桌面上时才存在；全屏视图每次进全屏新建 */
  View: ComponentType<ViewProps>;
}
