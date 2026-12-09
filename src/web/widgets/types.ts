import type { ComponentType, ReactNode } from 'react';
import type { BusEventName, BusEvents } from '../model/bus';

/* 全屏时带给部件的参数：会话里要选中哪个会话（convId），任务里要选中哪个任务（taskId） */
export interface FullParams {
  convId?: string;
  taskId?: number;
}

/* 部件注册表：新增部件 = 注册一个定义。桌面上有卡片的部件（会话、对话、今日概况、任务）带 Card；
   只有全屏的部件（此刻、设置）没有 Card，顶栏的标签条和全屏都照注册表走 */
export interface WidgetHandle {
  id: string;
  /** 订阅总线事件（部件卸载时自动取消） */
  on<K extends BusEventName>(type: K, fn: (payload: BusEvents[K]) => void): void;
  /** 光亮一下（'stream'）或红色脉冲（'error'） */
  flash(kind: 'stream' | 'error'): void;
  openFull(targetId?: string, params?: FullParams): void;
  readonly isFull: boolean;
  /** 等这个部件自己的形变（打开全屏、全屏里切换）结束以后再调 fn；现在没有形变就马上调。返回取消函数。
      形变期间看到的是挂上那一刻的画面（桌面上是冻结的副本），数字滚动这类一次性的入场动画要等它结束才开始，用户才看得到整段 */
  afterMorph(fn: () => void): () => void;
}
export interface ViewProps {
  params: FullParams;
  handle: WidgetHandle;
}
export interface CardProps {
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
  /** 光面：部件色、两团光的圆心（百分比，相对卡片）、大的一团挪一个来回的秒数和延迟（各部件错开，延迟为负是从中途开始） */
  lit: LitSpec;
  /** 这些总线事件会让标题旁的小字（sub、headTag）和部件色（litHue）重算；另外每 30 秒重算一次 */
  refreshOn?: BusEventName[];
  /** 此刻该用的部件色（跟着状态变，如「此刻」回复中是金、出错是红）。不写就一直用 lit.hue。
      外壳在部件刷新（refreshOn）时重新取，桌面卡片、全屏窗口、「此刻」的小窗、形变的外框都用它；
      换色时窗口上的 --ll-lit-hue（光、点、亮边）过渡 0.9 秒（app.css），形变的副本取复制那一刻的颜色；
      内容里用部件色的地方读 --w-hue（不过渡，换了就是新颜色，见 WidgetWindow、Card） */
  litHue?(): string;
  /** 订阅事件、放特效等副作用；返回的函数在部件被移除时调用 */
  init?(w: WidgetHandle): void | (() => void);
  /** 标题栏里，标题旁边的小字（如个数）；full 为真是全屏的标题栏，否则是桌面卡片的。返回空字符串就没有 */
  sub?(full: boolean): string;
  /** 桌面卡片的标题栏右边的按钮（如「对话」的「新对话」）；返回 null 就没有。用库的图标钮（size="sm"） */
  headBtns?(): ReactNode;
  /** 桌面卡片的标题栏里，小字后面的一枚小标签（如「会话」有未读时的「6 条未读」）；返回 null 就没有。数据变了靠 refreshOn 重算 */
  headTag?(): ReactNode;
  /** 点卡片（按钮、链接、输入框、列表的行以外的地方）进全屏之前先做的事，如「会话」先选好进哪个会话 */
  beforeCardOpen?(): void;
  /** 桌面上的卡片：固定的四个位置，只有这一种大小，内容铺满标题栏下面的整块 */
  Card?: ComponentType<CardProps>;
  /** 全屏的内容，每次进全屏新建 */
  View: ComponentType<ViewProps>;
}
