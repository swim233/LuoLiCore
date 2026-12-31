import { createAvatars, type Avatars } from '../avatars.js';
import { defineComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    avatars: Avatars;
  }
}

/** 头像（见 ../avatars.ts）：Telegram 前端见到群、人时报告给它，它照规矩排队去取，存进文件存储 */
export const avatars = defineComponent({
  name: 'avatars',
  title: '头像',
  affects: '面板中 Telegram 的群聊和联系人不显示头像',
  needs: ['webState', 'fileStore', 'slots', 'clock'],
  start({ webState, fileStore, slots, clock }, { bus, logger, quiesce, drain, defer }) {
    const service = createAvatars({
      webState,
      fileStore,
      logger,
      now: () => clock.now(),
      onUpdate: (update) => bus.emit('avatar:changed', update),
    });
    // 不再取头像：清掉排队的。要在 Telegram 收尾之前
    quiesce(() => service.close());
    // 正在取的那一个在 Telegram 关掉连接池时以出错结束、不记
    drain(() => service.settled());
    defer(slots.views.avatars.register(service));
    return service;
  },
});
