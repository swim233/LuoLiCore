import { embeddingConfigOf } from '../history/embedding.js';
import { openHistoryIndex, type HistoryIndex } from '../history/indexer.js';
import { createHistoryCalls, createHistoryTools, type HistoryToolDeps } from '../history/tools.js';
import { historyToolNames } from '../tool-names.js';
import { defineComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    history: { index: HistoryIndex; tools: HistoryToolDeps };
  }
}

/** 检索、读取历史消息（见 ../history/indexer.ts）：索引跟着主数据库的写入走，语义检索的向量照设置里的向量服务算 */
export const history = defineComponent({
  name: 'history',
  title: '历史消息检索',
  affects: '所有会话均无法检索更早的历史消息，聊天记录不受影响',
  needs: ['paths', 'storage', 'settings', 'replyActive', 'redact'],
  tools: {
    groups: [
      {
        id: 'history',
        title: '历史消息',
        // 用户审过的（.grill/history-search/final.md）
        desc: '检索、读取此会话中更早的消息。',
        tools: historyToolNames,
      },
    ],
    define: (history) => createHistoryTools(() => history().tools),
    variants: {
      settings: {
        when: (values) => embeddingConfigOf(values) === undefined,
        define: (history) => createHistoryTools(() => history().tools, { semantic: false }),
      },
    },
  },
  start({ paths, storage, settings, replyActive, redact }, { bus, logger, defer, run }) {
    const index = openHistoryIndex({
      path: paths.search,
      storage,
      logger,
      embedding: { config: () => embeddingConfigOf(settings.values()), redact },
    });
    // 回复收尾时还会检索，不能更早关。没做完的同步、对账放弃，下次启动时补
    defer(() => index.close());
    bus.on('storage:changed', (change) => index.onChange(change));
    bus.on('settings:changed', ({ names }) => {
      if (names.some((name) => name.startsWith('LUOLI_EMBEDDING_'))) index.vectors.configChanged();
    });
    run(() => index.reconcile());
    return { index, tools: { storage, index, calls: createHistoryCalls(replyActive) } };
  },
});
