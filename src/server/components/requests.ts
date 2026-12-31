import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    /** 没有东西给别的组件：发给模型的请求经口子 modelFetch 记下 */
    requests: undefined;
  }
}

/** 请求记录（见 ../../shared/request-log.ts），还没迁 */
export const requests = declareComponent({ name: 'requests' });
