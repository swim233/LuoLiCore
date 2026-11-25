import type { Logger } from '../../core/index.js';
import type { Events } from '../events.js';
import type { ServiceStatus } from '../types.js';
import type { Settings } from './settings.js';
import { settingItems } from './view.js';

/**
 * 设置改了以后推给面板（ADR-0016）：每次成功的修改推一次 settings 事件（27 项整份）；助手名称、网页会话的
 * 发言人名称变了（值变了，不只是来历）另推一次 status。推的时候内存里的设置已经换好了。
 * 出错只记日志（settings.notify_failed），不影响修改本身。返回取消订阅的函数
 */
export function announceSettings({
  settings,
  events,
  status,
  logger,
}: {
  settings: Pick<Settings, 'subscribe' | 'items' | 'defaultOf'>;
  events: Pick<Events, 'broadcast'>;
  status: () => ServiceStatus;
  logger: Logger;
}): () => void {
  return settings.subscribe(({ before, after }) => {
    try {
      events.broadcast('settings', { items: settingItems(settings) });
      if (
        before.LUOLI_NAME !== after.LUOLI_NAME ||
        before.LUOLI_WEB_NAME !== after.LUOLI_WEB_NAME
      ) {
        events.broadcast('status', status());
      }
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
        'settings.notify_failed',
      );
    }
  });
}
