import type { Logger, Storage } from '../../core/index.js';
import type { Settings } from './settings.js';

/**
 * 把各来源的名称记进数据库：现在记一遍，以后每次改了设置再记一遍。模型调用表里只有来源的 id，统计时照它显示名称；删掉的来源
 * 留着最后的名称。写不进去只记日志。名称是用户自己起的，可能带着地址，不进日志
 */
export function saveSourceNames({
  settings,
  storage,
  logger,
}: {
  settings: Pick<Settings, 'modelSources' | 'subscribe'>;
  storage: Pick<Storage, 'saveSourceNames'>;
  logger: Logger;
}): () => void {
  const save = async () => {
    try {
      await storage.saveSourceNames(settings.modelSources().sources);
    } catch (error) {
      logger.error({ error: (error as Error).message }, 'model_sources.save_names_failed');
    }
  };
  void save();
  return settings.subscribe(() => void save());
}
