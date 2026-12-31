import { createTitles } from '../titles.js';
import { defineComponent } from './component.js';

/** 会话的标题（见 ../titles.ts）：网页、CLI 会话的回复完成以后，在后台生成 */
export const titles = defineComponent({
  name: 'titles',
  title: '会话标题',
  affects: '新会话将不会自动生成标题',
  needs: ['storage', 'webState', 'prompts', 'gistSettings', 'gistQueue'],
  start({ storage, webState, prompts, gistSettings, gistQueue }, { bus, logger, drain }) {
    const service = createTitles({
      storage,
      webState,
      prompts,
      settings: gistSettings,
      queue: gistQueue,
      logger,
      onChange: (conversationId) => bus.emit('conversation:changed', { conversationId }),
    });
    // 和会话管理一起停：正在生成的中止
    drain(() => service.close());
    bus.on('reply:end', ({ conversationId, replyId }) => {
      if (replyId !== undefined) service.replied(conversationId, replyId);
    });
  },
});
