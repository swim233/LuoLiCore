import type { Logger } from '../../core/index.js';
import type { SettingProblemItem } from '../types.js';
import { problemText } from './definitions.js';
import { SettingsApplyError, SettingsWriteError, type UpdateProblem } from './settings.js';

// 设置的接口出错时怎么写：改设置、改模型来源、测试都用它

/** 不过的项写成接口里的样子：代号、说法和代号带的数 */
export function problemItems(problems: readonly UpdateProblem[]): SettingProblemItem[] {
  return problems.map(({ name, problem, item }): SettingProblemItem => {
    const { code, ...numbers } = problem;
    return {
      name,
      code,
      text: problemText(problem),
      ...numbers,
      ...(item === undefined ? {} : { item }),
    };
  });
}

/** 有几项不过（同一项有两个问题时算一项） */
export function problemCount(problems: readonly SettingProblemItem[]): number {
  return new Set(problems.map((problem) => problem.name)).size;
}

/** 校验过了却没存下来：记日志，给出回给面板的一句（500）。别的错照原样抛 */
export function saveFailure(error: unknown, logger: Logger): string {
  if (error instanceof SettingsWriteError) {
    logger.error({ error: error.message }, 'settings.write_failed');
    return '设置未保存：设置文件写入失败';
  }
  if (error instanceof SettingsApplyError) {
    logger.error({ error: error.message }, 'settings.apply_failed');
    return `设置未保存：${error.reason}`;
  }
  throw error;
}
