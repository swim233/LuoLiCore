import type { Logger } from '../core/index.js';
import type { Bus } from './bus.js';
import type { Events } from './events.js';
import type { StorageChange } from './observed-storage.js';
import type { AvatarEvent } from './types.js';
import { fileScheme, type Views } from './views.js';

/**
 * 把存储的写入通知（总线的 storage:changed，见 bus.ts）转成 SSE 事件，推给连着的面板：
 * - conversation（会话新建、改名、切段）→ 这个会话的 conversation 事件；
 * - message → message 事件（新写入或编辑过的那条），再推这个会话的 conversation 事件
 *   （预览、条数、未读数变了）；
 * - call → today 事件（今天的新汇总）；
 * - task → task 事件（这个任务此刻的样子）；
 * - memory → memory 事件（这个会话此刻有几条记忆，ADR-0019；合并后的那份变了时也只推一个，带 shared）；
 * - memory-sharing → 一个 memory_sharing 事件（哪些会话用合并后的那份记忆变了，ADR-0042）。
 * 总线上另外几种：
 * - conversation:changed、task:changed 同上面的 conversation、task；
 * - avatar:changed → avatar 事件，对得上某个会话（群自己、私聊的对方）时再推那个会话的 conversation 事件（行里的头像变了）；
 * - image:settled → image-description 事件，带着这张图此刻的描述（同 GET /api/images/:name；没有描述时不带，如失败了还
 *   不到 3 次、排着时开关关了、读不到文件）。
 * 另有核心服务的时区改了（timeZoneChanged，ADR-0034）→ 一次 today 事件，再给任务列表（GET /api/tasks 的那些）里的
 * 每一个推一次 task 事件：「今天」、周期任务的下次到点、截止日期的说法跟着时区变。
 * 按收到的先后一个个处理，事件的顺序与写入的顺序相同；没有面板连着时不做事。
 * 出错只记日志（只有事件种类与会话 id）
 */
export function relayChanges({
  views,
  events,
  bus,
  logger,
}: {
  views: Views;
  events: Events;
  bus: Pick<Bus, 'on'>;
  logger: Logger;
}): {
  onChange: (change: StorageChange) => void;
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
      const { conversationId, shared } = change;
      events.broadcast('memory', {
        conversationId,
        count: await views.memoryCount(conversationId),
        ...(shared ? { shared } : {}),
      });
      return;
    }
    if (change.type === 'memory-sharing') {
      events.broadcast('memory_sharing', {});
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

  /** 排进队列，按收到的先后一个个处理；出错只记日志，fields 说明是哪一件 */
  function enqueue(fields: Record<string, unknown>, run: () => Promise<void>): void {
    queue = queue.then(run).catch((error: unknown) => {
      logger.error(
        {
          ...fields,
          error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        },
        'web.relay_failed',
      );
    });
  }

  function onChange(change: StorageChange): void {
    const conversationId = 'conversationId' in change ? change.conversationId : undefined;
    enqueue({ change: change.type, conversationId }, () => relay(change));
  }

  bus.on('storage:changed', onChange);
  bus.on('conversation:changed', ({ conversationId }) =>
    onChange({ type: 'conversation', conversationId }),
  );
  bus.on('task:changed', ({ conversationId, taskId }) =>
    onChange({ type: 'task', conversationId, taskId }),
  );
  bus.on('image:settled', ({ url }) =>
    enqueue({ change: 'image-description' }, async () => {
      if (events.size === 0) return;
      const description = await views.description(url);
      events.broadcast('image-description', {
        name: url.slice(fileScheme.length),
        ...(description ? { description } : {}),
      });
    }),
  );
  bus.on('avatar:changed', (update) =>
    enqueue({ change: 'avatar', platform: update.platform }, () => relayAvatar(update)),
  );

  return {
    onChange,
    timeZoneChanged() {
      enqueue({ change: 'time-zone' }, async () => {
        if (events.size === 0) return;
        events.broadcast('today', await views.today());
        for (const task of await views.tasks()) events.broadcast('task', task);
      });
    },
    /** 已经收到的通知都处理完（测试、退出用） */
    settled: () => queue,
  };
}
