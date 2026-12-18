import type { Logger } from '../core/index.js';
import type { Events } from './events.js';
import type { StorageChange } from './observed-storage.js';
import type { AvatarEvent } from './types.js';
import { fileScheme, type Views } from './views.js';

/**
 * 把存储的写入通知转成 SSE 事件，推给连着的面板：
 * - conversation（会话新建、改名、切段）→ 这个会话的 conversation 事件；
 * - message → message 事件（新写入或编辑过的那条），再推这个会话的 conversation 事件
 *   （预览、条数、未读数变了）；
 * - call → today 事件（新的今日概况）；
 * - task → task 事件（这个任务此刻的样子）；
 * - memory → memory 事件（这个会话此刻有几条记忆，ADR-0019）。
 * 另有头像变了（onAvatar，见 avatars.ts）→ avatar 事件，对得上某个会话（群自己、私聊的对方）时再推那个会话的
 * conversation 事件（行里的头像变了）。
 * 另有一张图离开了写描述的队列（onDescription，接在核心描述队列的 onSettled 上）→ image-description 事件，带着它
 * 此刻的描述（同 GET /api/images/:name；没有描述时不带，如失败了还不到 3 次、排着时开关关了、读不到文件）。
 * 另有核心服务的时区改了（timeZoneChanged，ADR-0034）→ 一次 today 事件，再给任务列表（GET /api/tasks 的那些）里的
 * 每一个推一次 task 事件：「今天」、周期任务的下次到点、截止日期的说法跟着时区变。
 * 按写入的先后一个个处理，事件的顺序与写入的顺序相同；没有面板连着时不做事。
 * 出错只记日志（只有事件种类与会话 id）
 */
export function relayChanges({
  views,
  events,
  logger,
}: {
  views: Views;
  events: Events;
  logger: Logger;
}): {
  onChange: (change: StorageChange) => void;
  onAvatar: (update: AvatarEvent) => void;
  onDescription: (url: string) => void;
  timeZoneChanged: () => void;
  settled: () => Promise<void>;
} {
  let queue = Promise.resolve();

  async function relayAvatar(update: AvatarEvent): Promise<void> {
    if (events.size === 0) return;
    events.broadcast('avatar', update);
    const row = await views.rowOf(update.platform, update.id);
    if (row) events.broadcast('conversation', row);
  }

  async function relay(change: StorageChange): Promise<void> {
    if (events.size === 0) return;
    if (change.type === 'call') {
      events.broadcast('today', await views.today());
      return;
    }
    if (change.type === 'task') {
      const task = await views.task(change.taskId);
      if (task) events.broadcast('task', task);
      return;
    }
    if (change.type === 'memory') {
      const { conversationId } = change;
      events.broadcast('memory', {
        conversationId,
        count: await views.memoryCount(conversationId),
      });
      return;
    }
    if (change.type === 'message') {
      const message = await views.message(change.conversationId, change.messageId);
      if (message) {
        events.broadcast('message', {
          conversationId: change.conversationId,
          message,
          edited: change.edited,
        });
      }
    }
    const row = await views.row(change.conversationId);
    if (row) events.broadcast('conversation', row);
  }

  return {
    onChange(change) {
      queue = queue
        .then(() => relay(change))
        .catch((error: unknown) => {
          logger.error(
            {
              change: change.type,
              conversationId: change.conversationId,
              error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
            },
            'web.relay_failed',
          );
        });
    },
    onAvatar(update) {
      queue = queue
        .then(() => relayAvatar(update))
        .catch((error: unknown) => {
          logger.error(
            {
              change: 'avatar',
              platform: update.platform,
              error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
            },
            'web.relay_failed',
          );
        });
    },
    timeZoneChanged() {
      queue = queue
        .then(async () => {
          if (events.size === 0) return;
          events.broadcast('today', await views.today());
          for (const task of await views.tasks()) events.broadcast('task', task);
        })
        .catch((error: unknown) => {
          logger.error(
            {
              change: 'time-zone',
              error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
            },
            'web.relay_failed',
          );
        });
    },
    onDescription(url) {
      queue = queue
        .then(async () => {
          if (events.size === 0) return;
          const description = await views.description(url);
          events.broadcast('image-description', {
            name: url.slice(fileScheme.length),
            ...(description ? { description } : {}),
          });
        })
        .catch((error: unknown) => {
          logger.error(
            {
              change: 'image-description',
              error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
            },
            'web.relay_failed',
          );
        });
    },
    /** 已经收到的通知都处理完（测试、退出用） */
    settled: () => queue,
  };
}
