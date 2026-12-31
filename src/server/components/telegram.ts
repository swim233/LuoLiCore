import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    /** 没有东西给别的组件：收发消息、到点的入口、投递方都经口子 */
    telegram: undefined;
  }
}

/** Telegram 前端（见 ../telegram.ts），还没迁。没有设置 bot token 时没有 */
export const telegram = declareComponent({ name: 'telegram' });
