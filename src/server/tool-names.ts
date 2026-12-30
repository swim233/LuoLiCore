import { historyToolName } from './location/history-texts.js';
import { intervalToolName, locateToolName } from './location/texts.js';

// 核心服务自己的工具里，别处要按名字认的几个：设置来源决定这一次给不给，工具箱分组，worker 去掉它没有的。记忆的三个在
// memories/rules.ts，位置的三个各在自己的说明旁边

/** 「测试监听」：它的开关关着时，任务工具里监听的部分一并去掉（ADR-0023） */
export const tryMonitorName = 'try_monitor';

export const searchHistoryName = 'search_history';
export const readHistoryName = 'read_history';
export const historyToolNames = [searchHistoryName, readHistoryName] as const;

export const sendFileName = 'send_file';
export const sendTextFileName = 'send_text_file';
/** 两个工具的名字，照发给模型的次序 */
export const sendFileToolNames: readonly string[] = [sendFileName, sendTextFileName];

export const originalImageToolName = 'get_original_image';

export const workerToolName = 'run_worker';
export const stopWorkerToolName = 'stop_worker';

/** 照发给模型的次序 */
export const locationToolNames: readonly string[] = [
  locateToolName,
  intervalToolName,
  historyToolName,
];

/** worker 没有的工具：不能再派 worker、不能中止 worker；往会话里发东西归洛璃，它有的是保存（见 worker/service.ts 的 run）；用户的位置只给她 */
const withheld: ReadonlySet<string> = new Set([
  workerToolName,
  stopWorkerToolName,
  ...sendFileToolNames,
  ...locationToolNames,
]);

/** 她的这个工具，worker 有没有（她这一次有的话） */
export const workerHas = (tool: string) => !withheld.has(tool);
