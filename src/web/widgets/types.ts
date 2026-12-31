import type { ComponentType, ReactNode } from 'react';
import type { BusEventName, BusEvents } from '../model/bus';

/* 打开整页时带给部件的参数：里面要选中哪个会话（convId） */
export interface FullParams {
  convId?: string;
}

/* 部件注册表：新增部件 = 注册一个定义。右列有卡片、能展开成整页的（此刻、数据统计、任务）带 Card 和 View；
   设置只有整页；会话两样都没有，由外壳直接放在左列、中间和右列（shell/Shell.tsx） */
export interface WidgetHandle {
  id: string;
  /** 订阅总线事件（部件卸载时自动取消） */
  on<K extends BusEventName>(type: K, fn: (payload: BusEvents[K]) => void): void;
  /** 打开一个整页；target 是 sessions 时是换中间的对话（params.convId），并收回整页 */
  openFull(targetId?: string, params?: FullParams): void;
  readonly isFull: boolean;
  /** 等形变（打开、切换、收回整页）停下以后再调 fn；现在没有形变就马上调。返回取消函数。
      数字滚动这类一次性的入场动画要等它停下才开始，用户才看得到整段 */
  afterMorph(fn: () => void): () => void;
  /** 整页底边常驻的条（设置的保存条）现在多高，没有了写 0：提示条摆在它上面 */
  setFoot(height: number): void;
}
export interface ViewProps {
  params: FullParams;
  handle: WidgetHandle;
}
export interface CardProps {
  handle: WidgetHandle;
}
/** 相对面板左上角的 css 像素；不用自己取整到设备像素 */
export interface ViewPlace {
  left: number;
  top: number;
  width: number;
  height: number;
  /** 圆角，不写是 24 */
  radius?: number;
}
/** panel 是整个面板多大 */
export type PlaceView = (panel: { width: number; height: number }) => ViewPlace;

export interface WidgetDef {
  id: string;
  name: string;
  /** 内容出错时的说明里，「其他窗口不受影响。」后面还要说的：重新加载保留什么、丢什么。没有要说的不填 */
  errorNote?: string;
  /** 18×18 的线条图标 */
  icon: ReactNode;
  /** 这些总线事件会让卡片标题旁的几样（sub、headTag、headBtns）重算；另外每 30 秒重算一次 */
  refreshOn?: BusEventName[];
  /** 订阅事件等副作用；返回的函数在部件被移除时调用 */
  init?(w: WidgetHandle): void | (() => void);
  /** 卡片标题旁边的小字（如个数）；返回空字符串就没有。full 为真是问整页的，现在没有地方显示 */
  sub?(full: boolean): string;
  /** 卡片标题那一行右边的控件；返回 null 就没有。它们的右边一直给斜箭头留着地方（styles/shell.css 的 .card-btns） */
  headBtns?(): ReactNode;
  /** 卡片标题后面的一枚小标签；返回 null 就没有。数据变了靠 refreshOn 重算 */
  headTag?(): ReactNode;
  /** 从卡片展开时带给整页的参数（卡片里正看着哪个会话），展开的那一刻问一次。点空处、点名字、点左上角的状态都算；
      带着 convId 指名打开的、在整页之间切换的不问 */
  openWith?(): FullParams;
  /** 右列的卡片 */
  Card?: ComponentType<CardProps>;
  /** 整页的内容，每次打开新建 */
  View?: ComponentType<ViewProps>;
  /** 整页停下来摆在哪（窗口大小变了会再问）。不写就是盖住中间和右列；写了的四周露着，后面整个面板压暗，不藏起来 */
  place?: PlaceView;
}
