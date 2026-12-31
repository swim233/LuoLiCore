import type { Gists } from '../gists/service.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    gists: Gists;
  }
}

/** 标题摘要（见 ../gists/service.ts），还没迁：任务的标题、worker 的标题和摘要。关着网页服务时没有：存在 web.db 里 */
export const gists = declareComponent({ name: 'gists' });
