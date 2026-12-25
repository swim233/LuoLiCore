import type { Logger } from '../../core/index.js';
import type { Events } from '../events.js';
import type { PluginStatuses } from '../plugin-host/declaration.js';
import type { ServiceStatus, SettingsService, SettingsTool } from '../types.js';
import type { PluginRows } from './plugins-view.js';
import type { Settings } from './settings.js';
import type { SourcePauses } from './source-pauses.js';
import { modelSourcesView, settingItems, type TelegramNames } from './view.js';

/**
 * 设置改了以后推给面板（ADR-0016）：每次成功的修改推一次 settings 事件（各项和模型来源整份，两个白名单带名称）；
 * 助手名称、网页会话的发言人名称变了（值变了，不只是来历），或者启动了 Telegram、唤醒词变了，另推一次
 * status。这次修改动了插件的项时（ADR-0023），settings 事件另带工具、服务此刻的情况（给了 tools、services 时；
 * 要在工具箱照新的设置重新算过以后取，所以这里要登记在它后面）。给了 plugins 时（ADR-0030）每次另带插件和留着的
 * 设置；删了留着的设置以后、有插件进入「安装中」时（给了 installing 时）也推一次（各项、插件、留着的）。各项取修改那一刻的；名称现读，读的时候
 * 不挡着修改。几次修改的事件照修改的先后推出。
 * 出错只记日志（settings.notify_failed），不影响修改本身。返回取消订阅的函数
 */
export function announceSettings({
  settings,
  events,
  status,
  names,
  telegram,
  tools,
  services,
  statuses,
  plugins,
  installing,
  sourcePauses,
  logger,
}: {
  settings: Pick<
    Settings,
    | 'subscribe'
    | 'subscribeKept'
    | 'items'
    | 'defaultOf'
    | 'pluginItems'
    | 'catalog'
    | 'modelSources'
  >;
  events: Pick<Events, 'broadcast'>;
  status: () => ServiceStatus;
  /** 白名单里 id 的名称（见 telegramNames） */
  names: () => Promise<TelegramNames | undefined>;
  /** 启动了 Telegram：唤醒词在状态里，变了推 status */
  telegram: boolean;
  /** 工具此刻的情况（见 describeTools） */
  tools?: () => SettingsTool[];
  /** 服务此刻的情况（见 describeServices） */
  services?: () => SettingsService[];
  /** 插件的设置项的状态（插件安装时报的，ADR-0025、ADR-0030） */
  statuses?: PluginStatuses;
  /** 插件、留着的设置（见 pluginRows，ADR-0030） */
  plugins?: () => PluginRows;
  /** 订阅「有插件进入安装中」（宿主的 onInstalling）：面板要看得到安装中 */
  installing?: (listener: () => void) => () => void;
  /** 哪些模型来源暂停着 */
  sourcePauses?: SourcePauses;
  logger: Logger;
}): () => void {
  // 推事件排成一串：读名称是异步的，前一次推完再推下一次
  let queue: Promise<void> = Promise.resolve();
  const failed = (error: unknown) =>
    logger.error(
      { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
      'settings.notify_failed',
    );
  /** 推一次 settings 事件：各项、模型来源、extra 和插件、留着的设置都取这一刻的 */
  const announce = (extra: object, statusChanged = false) => {
    const items = settings.items();
    const plugin = settings.pluginItems();
    const state = {
      items: () => items,
      pluginItems: () => plugin,
      defaultOf: settings.defaultOf,
      catalog: settings.catalog,
    };
    const modelSources = modelSourcesView(settings.modelSources(), sourcePauses);
    const rows = plugins?.() ?? {};
    queue = queue
      .then(async () => {
        const known = await names();
        events.broadcast('settings', {
          items: settingItems(state, known, statuses),
          modelSources,
          ...extra,
          ...rows,
        });
        if (statusChanged) events.broadcast('status', status());
      })
      .catch(failed);
  };
  const changes = settings.subscribe(({ before, after, changed, restored }) => {
    // 修改那一刻的（之后再改的由下一次推）
    const pluginTouched = [...changed, ...restored].some(
      (name) => settings.catalog.pluginOf(name) !== undefined,
    );
    const extra = pluginTouched
      ? { ...(tools ? { tools: tools() } : {}), ...(services ? { services: services() } : {}) }
      : {};
    const statusChanged =
      before.LUOLI_NAME !== after.LUOLI_NAME ||
      before.LUOLI_WEB_NAME !== after.LUOLI_WEB_NAME ||
      (telegram && before.LUOLI_WAKE_WORDS.join(',') !== after.LUOLI_WAKE_WORDS.join(','));
    announce(extra, statusChanged);
  });
  const forgotten = settings.subscribeKept(() => announce({}));
  const started = installing?.(() => announce({}));
  return () => {
    changes();
    forgotten();
    started?.();
  };
}
