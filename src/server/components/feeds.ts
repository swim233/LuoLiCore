import type { FeedsDb } from '../feeds-db.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    feeds: FeedsDb;
  }
}

/** 监听的库（见 ../feeds-db.ts），还没迁：每天的请求数，监听的来源、动态、谁在盯 */
export const feeds = declareComponent({ name: 'feeds' });
