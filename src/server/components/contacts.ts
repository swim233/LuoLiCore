import { createContacts, type Contacts } from '../contacts/service.js';
import { defineComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    contacts: Contacts;
  }
}

/** 白名单外的联系人和群（见 ../contacts/service.ts）：Telegram 前端见到时报告给它，面板选人、选群时列出来 */
export const contacts = defineComponent({
  name: 'contacts',
  title: '白名单外联系人与群组',
  affects:
    '设置中可供选择的用户和群组不完整，本次运行期间也不记录新出现的；消息收发与已有的白名单不受影响',
  needs: ['webState', 'slots', 'clock'],
  // 只是取名单时顺带去取头像
  optional: ['avatars'],
  start({ webState, slots, clock, avatars }, { logger, defer }) {
    const service = createContacts({
      store: webState.contacts,
      avatars,
      logger,
      now: () => clock.now(),
    });
    defer(slots.views.contacts.register(service));
    return service;
  },
});
