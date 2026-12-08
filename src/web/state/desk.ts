import { createStore, useStore } from '@luoli/ui/store';
import { bus } from '../model/bus';
import { link } from '../model/link';
import type { FullParams, WidgetDef, WidgetHandle } from '../widgets/types';
import { useEffect, useState } from 'react';

/* 桌面的状态层：部件定义（注册表）、全屏。桌面上四张卡片的位置和大小是固定的（shell/Desk.tsx、styles/desk.css），没有布局可存。
   外部 store + 动作（见 actions.ts）；组件用 useDesk(selector) 订阅 */

/** 桌面上的四张卡片，按从上到下、从左到右的次序（位置见 styles/desk.css） */
export const DESK_IDS = ['sessions', 'chat', 'today', 'tasks'] as const;

export interface FullState {
  id: string;
  params: FullParams;
  /** 每次进入全屏加一，用来判断异步收尾是不是已经过期 */
  seq: number;
}
export interface DeskState {
  /** 最后一次点过、焦点进过的卡片（对话的 Esc 中止看它，见 widgets/chat/chatEsc.ts） */
  activeId: string | null;
  full: FullState | null;
  /** 全屏层里现在有的窗口（切换、关闭的过渡期间，旧窗口还要留着，直到过渡结束） */
  fsWins: { key: number; id: string; params: FullParams }[];
}

export const desk = createStore<DeskState>({
  activeId: null,
  full: null,
  fsWins: [],
});
export const useDesk = <R>(sel: (s: DeskState) => R) => useStore(desk, sel);

/* --- 注册表 --- */
const defs = new Map<string, WidgetDef & { _offs?: (() => void)[]; _h?: WidgetHandle }>();
export const getDef = (id: string) => defs.get(id);

/* 总线订阅挂在部件上 */
export type FlashFn = (id: string, kind: 'stream' | 'error') => void;
export const hooks: {
  flash: FlashFn;
  openFull: (id: string, params?: FullParams) => void;
  afterMorph: (id: string, fn: () => void) => () => void;
} = {
  flash: () => {},
  openFull: () => {},
  afterMorph: (_id, fn) => {
    fn();
    return () => {};
  },
};

export function registerWidget(def: WidgetDef) {
  const offs: (() => void)[] = [];
  const handle: WidgetHandle = {
    id: def.id,
    on(type, fn) {
      offs.push(bus.on(type, fn));
    },
    flash(kind) {
      hooks.flash(def.id, kind);
    },
    openFull(target, params) {
      hooks.openFull(target || def.id, params);
    },
    get isFull() {
      const f = desk.get().full;
      return !!(f && f.id === def.id);
    },
    afterMorph(fn) {
      return hooks.afterMorph(def.id, fn);
    },
  };
  defs.set(def.id, Object.assign(def, { _offs: offs, _h: handle }));
  const ret = def.init?.(handle);
  if (typeof ret === 'function') offs.push(ret);
}

/** 部件自己的颜色：定义里的 litHue（跟着状态变）有就用它，没有就是 lit.hue。不看连接。
    内容里用部件色的地方（渐变字、标签、刻度、曲线）用它（卡片、全屏窗口写成 --w-hue，app.css 的 .w-view、desk.css 的 .dk-body 接成内容里的 --ll-lit-hue）：
    它不过渡，换了就是新颜色，连接断开、恢复时也不变（这几个部件断开时内容换成了提示，用不到它） */
export const contentHueOf = (def: WidgetDef): string => def.litHue?.() ?? def.lit.hue;
/** 部件此刻的光的颜色（光、点、亮边用，写成 --ll-lit-hue，换色走 0.9 秒的过渡）：和核心服务的连接断了（link 的 down）时
    都是库的「暗着」的灰蓝（--ll-lit-dim-hue），不管原来是什么颜色，点、亮边的光随它变灰；别的时候就是部件自己的颜色 */
export const DIM_HUE = 'var(--ll-lit-dim-hue)';
export const hueOf = (def: WidgetDef): string =>
  link.get().phase === 'down' ? DIM_HUE : contentHueOf(def);

/* 标题旁的小字：部件声明的事件来了就重算，另外每 30 秒重算一次（「3 分钟前」要变） */
export function useWidgetRefresh(def: WidgetDef | undefined) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!def) return;
    const bump = () => setN((n) => n + 1);
    // 连接断开、恢复：光的颜色（hueOf）要重算
    const offs = [...(def.refreshOn || []), 'link' as const].map((t) => bus.on(t, bump));
    const timer = setInterval(bump, 30000);
    return () => {
      offs.forEach((f) => f());
      clearInterval(timer);
    };
  }, [def]);
}
