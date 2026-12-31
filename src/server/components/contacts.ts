import type { Contacts } from '../contacts/service.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    contacts: Contacts;
  }
}

/** 联系人名单（见 ../contacts/service.ts），还没迁。关着网页服务时没有：没有地方看 */
export const contacts = declareComponent({ name: 'contacts' });
