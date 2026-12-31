import { historyToolName } from './location/history-texts.js';
import { recordsToolName } from './location/records-texts.js';
import { intervalToolName, locateToolName } from './location/texts.js';

// 核心服务自己的工具里，别处要按名字认的几个。记忆的三个在 memories/rules.ts，位置的四个各在自己的说明旁边

/** 核心服务自己的工具组的 id：插件名不能是它们（插件的组的 id 是插件名）。组件声明的组要先写在这里 */
export const coreGroupIds = [
  'services',
  'tasks',
  'monitors',
  'memory',
  'history',
  'files',
  'captions',
  'worker',
  'location',
] as const;

/** 「测试监听」：它的开关关着时，任务工具里监听的部分一并去掉（ADR-0023） */
export const tryMonitorName = 'try_monitor';

export const searchHistoryName = 'search_history';
export const readHistoryName = 'read_history';
export const historyToolNames = [searchHistoryName, readHistoryName] as const;

export const sendFileName = 'send_file';
export const sendTextFileName = 'send_text_file';
/** 两个工具的名字，照发给模型的次序 */
export const sendFileToolNames: readonly string[] = [sendFileName, sendTextFileName];
/** 只有 worker 有的两个保存工具 */
export const saveFileName = 'save_file';
export const saveTextFileName = 'save_text_file';

export const originalImageToolName = 'get_original_image';

export const workerToolName = 'run_worker';
export const stopWorkerToolName = 'stop_worker';

/** 照发给模型的次序 */
export const locationToolNames: readonly string[] = [
  locateToolName,
  intervalToolName,
  historyToolName,
  recordsToolName,
];
