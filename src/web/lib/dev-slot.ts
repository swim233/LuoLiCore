import type { ComponentType } from 'react';

/* 开发模式往页面里插东西的口子：演示控制面板。dev/index.ts 在开发模式启动时填上，
   正式构建里这两样始终是空的（那段代码根本不会被打进去，见 main.tsx） */
export const devSlot: {
  Panel: ComponentType | null;
  /** 出错兜底的抛错开关：Probe 放在每个兜底里面，开着时渲染就抛错；兜底接住时调 caught */
  crash: { Probe: ComponentType<{ at: string }>; caught: (at: string) => void } | null;
} = { Panel: null, crash: null };

/* Esc 的额外处理：排在「对话生成中先中止」之后、「退出全屏」之前。返回 true 表示这次 Esc 已经处理了 */
export const escHooks: ((e: KeyboardEvent) => boolean)[] = [];

/* 数据统计「现在是几点几分」的开发模式替身：演示面板选了固定的数据档位（示例、0 点、23 点）时 dev/ 里填一个钟面时间，卡片用它代替按核心服务的时区算的；
   null 是照实际。正式构建里 dev/ 不会被引进来，它始终是 null */
export const devClock: { now: { hour: number; minute: number } | null } = { now: null };
