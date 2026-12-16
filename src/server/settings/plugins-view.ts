import { installedSettingName, type PluginHost } from '../plugin-host/host.js';
import type { SettingsKept, SettingsPlugin } from '../types.js';
import type { KeptSettings } from './layout.js';
import { mayBeRuntimeItem } from './plugin-settings.js';
import type { Settings } from './settings.js';

// 设置的接口里的插件和留着的设置（ADR-0030）：GET /api/settings、settings 事件、删留着的设置的返回都用这一份

export type PluginRows = { plugins: SettingsPlugin[]; kept: SettingsKept[] };

/** 插件此刻的情况、设置文件里此刻原样留着的（见 SettingsPlugin、SettingsKept） */
export function pluginRows({
  host,
  settings,
}: {
  host: Pick<PluginHost, 'states' | 'loadFailed' | 'running' | 'names'>;
  settings: Pick<Settings, 'kept' | 'catalog'>;
}): PluginRows {
  const plugins = host
    .states()
    .map(
      ({ name, id, source, status, reason, title, description, settings: names, registered }) => ({
        name,
        id,
        source,
        ...(status === 'load-failed' ? {} : { installedSetting: installedSettingName(name) }),
        status,
        ...(reason === undefined ? {} : { reason }),
        ...(title === undefined ? {} : { title }),
        ...(description === undefined ? {} : { description }),
        settings: [...names],
        ...(registered
          ? {
              registered: {
                tools: [...registered.tools],
                services: [...registered.services],
                commands: registered.commands.map((command) => ({ ...command })),
                modules: [...registered.modules],
              },
            }
          : {}),
      }),
    );
  return {
    plugins,
    kept: keptRows(settings.kept(), {
      defined: (name) => settings.catalog.get(name) !== undefined,
      running: host.running(),
      order: host.names(),
      loadFailed: host.loadFailed(),
    }),
  };
}

/**
 * 留着的设置一处一条：找到的插件的块里它此刻没定义的键（照插件的次序）、整块留着的（照设置文件里的次序；插件加载
 * 失败的另说）、最外层没人认领的。
 * - 表里有的项（值不合规、当作没写而留着的）不算：存了新值、恢复以后自然拿掉，不该经这里删。
 * - 没在运行的插件的块里，像是工具开关、服务三项的键不算：它装上以后才定义这些项，值要留着（同启动时的提示，
 *   没在运行的插件不说）
 * - 运行中删掉的插件（数据目录里拿走了目录）：它的值转成留着的时候记在块里的键那一份（块写回原处），但插件已经
 *   不在了，照整块留着的算（插件不存在；名字在加载失败的里面时是加载失败），键全列
 */
export function keptRows(
  kept: KeptSettings,
  {
    defined,
    running,
    order,
    loadFailed,
  }: {
    defined: (name: string) => boolean;
    running: readonly string[];
    order: readonly string[];
    loadFailed: readonly string[];
  },
): SettingsKept[] {
  const rank = (block: string) => {
    const index = order.indexOf(block);
    return index < 0 ? Infinity : index;
  };
  const found = [...kept.keys].filter(([block]) => order.includes(block));
  const gone = [...kept.keys].filter(([block]) => !order.includes(block));
  const undefinedRows = found
    .map(([block, entries]): SettingsKept => {
      const keys = Object.keys(entries).filter(
        (name) => !defined(name) && (running.includes(block) || !mayBeRuntimeItem(name)),
      );
      return { block, reason: 'undefined', keys };
    })
    .filter((row) => row.keys.length > 0)
    .sort((a, b) => rank(a.block!) - rank(b.block!));
  const blockRows = [...kept.blocks, ...gone].map(([block, entries]): SettingsKept => ({
    block,
    reason: loadFailed.includes(block) ? 'load-failed' : 'missing',
    keys: Object.keys(entries),
  }));
  const top = Object.keys(kept.top ?? {}).filter((name) => !defined(name));
  return [
    ...undefinedRows,
    ...blockRows.filter((row) => row.keys.length > 0),
    ...(top.length > 0 ? [{ reason: 'unclaimed' as const, keys: top }] : []),
  ];
}
