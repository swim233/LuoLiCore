import { createStore, useStore } from '@luoli/ui/store';
import { bus } from '../model/bus';
import type { FullParams, WidgetDef, WidgetHandle } from '../widgets/types';
import { useEffect, useState } from 'react';

/* 面板的状态层：部件定义（注册表）、现在开着哪个整页、右列放的是卡片还是会话的资料。
   外部 store + 动作（见 actions.ts）；组件用 useDesk(selector) 订阅 */

/** 右列的三张卡片，从上到下。同时是整页顶上标签条的次序 */
export const CARD_IDS = ['now', 'stats', 'tasks'] as const;

interface FullState {
  id: string;
  params: FullParams;
  /** 每次打开、切换加一，用来判断异步的收尾是不是已经过期 */
  seq: number;
}
interface DeskState {
  /** 最后一次点过、焦点进过的地方：sessions 是中间的对话，别的是卡片（对话的 Esc 中止看它，见 widgets/chat/chatEsc.ts） */
  activeId: string | null;
  /** 开着的整页；正在收回去时已经是 null */
  full: FullState | null;
  /** 页面上现在有的整页内容：切换时旧的淡完才拿掉，收回去时走完才拿掉。size 是挂上那一刻多大，以后由 shell/morph.ts 直接改 */
  views: {
    key: number;
    id: string;
    params: FullParams;
    size: { width: number; height: number };
  }[];
  /** 右列换成当前会话的资料（记忆、任务、信息） */
  info: boolean;
}

export const desk = createStore<DeskState>({
  activeId: null,
  full: null,
  views: [],
  info: false,
});
export const useDesk = <R>(sel: (s: DeskState) => R) => useStore(desk, sel);

/* --- 注册表 --- */
const defs = new Map<string, WidgetDef & { _offs?: (() => void)[]; _h?: WidgetHandle }>();
export const getDef = (id: string) => defs.get(id);

/* 部件要用的外壳动作：actions.ts 加载时填上（部件不直接引它，免得循环引用） */
export const hooks: {
  openFull: (id: string, params?: FullParams) => void;
  afterMorph: (fn: () => void) => () => void;
  setFoot: (id: string, height: number) => void;
} = {
  openFull: () => {},
  afterMorph: (fn) => {
    fn();
    return () => {};
  },
  setFoot: () => {},
};

export function registerWidget(def: WidgetDef) {
  const offs: (() => void)[] = [];
  const handle: WidgetHandle = {
    id: def.id,
    on(type, fn) {
      offs.push(bus.on(type, fn));
    },
    openFull(target, params) {
      hooks.openFull(target || def.id, params);
    },
    afterMorph(fn) {
      return hooks.afterMorph(fn);
    },
    setFoot(height) {
      hooks.setFoot(def.id, height);
    },
  };
  defs.set(def.id, Object.assign(def, { _offs: offs, _h: handle }));
  const ret = def.init?.(handle);
  if (typeof ret === 'function') offs.push(ret);
}

/* 标题旁的小字：部件声明的事件来了就重算，另外每 30 秒重算一次（「3 分钟前」要变） */
export function useWidgetRefresh(def: WidgetDef | undefined) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!def) return;
    const bump = () => setN((n) => n + 1);
    const offs = [...(def.refreshOn || []), 'link' as const].map((t) => bus.on(t, bump));
    const timer = setInterval(bump, 30000);
    return () => {
      offs.forEach((f) => f());
      clearInterval(timer);
    };
  }, [def]);
}
