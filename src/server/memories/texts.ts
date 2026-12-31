import { formatRef } from '../../core/index.js';
import { dateMismatchText, type DateMismatch } from './dates.js';
import { countLimit, memoryLimits } from './rules.js';

// 改动记忆不成的原因，和它写成给模型看的话：洛璃的工具、插件的 ctx.memories 都用

const { maxChars, perReply } = memoryLimits;

/**
 * 一次改动不成的原因（工具、面板各自换成自己的说法）：
 * - empty：整理以后内容是空的；too-long：整理以后超过上限，chars 是整理以后的码点数，limit 是上限（往事的另算）；
 * - full：这个会话的记忆已经满了（新增时）；shared 时满的是合并后的那份，上限是它的（见 countLimit）；
 * - duplicate：已有内容相同的记忆（更新时是别的一条），ref 是它的编号（不带 `#`）；
 * - missing：这个会话没有这几条（认不出的编号也算），refs 是显示用的写法：认得出的是 `#` 加小写，
 *   认不出的是原来填的字（截到 20 个字符），按给的先后、不重复；shared 时是合并后的那份里没有；
 * - reply-limit：这次改动会让这次回复改动的条数超过上限（只有洛璃在回复里的改动有）；
 * - date-mismatch：内容里成对的日期和星期对不上，mismatches 是对不上的那几对（洛璃的新增、更新查，整理、插件的新增
 *   也查，面板的不查；见 rules.ts 的 checksDates）
 */
export type MemoryProblem =
  | { code: 'empty' }
  | { code: 'too-long'; chars: number; limit: number }
  | { code: 'full'; shared?: true }
  | { code: 'duplicate'; ref: string }
  | { code: 'missing'; refs: string[]; shared?: true }
  | { code: 'reply-limit' }
  | { code: 'date-mismatch'; mismatches: DateMismatch[] };

/** 不成的原因写成给模型看的一句话。missing 在删除时多半句「未删除任何记忆」；合并后的那份记忆的不说「此会话」 */
export function problemText(problem: MemoryProblem, action: 'add' | 'update' | 'delete'): string {
  switch (problem.code) {
    case 'empty':
      return '记忆内容不能为空';
    case 'too-long':
      return `记忆内容超过 ${maxChars} 字（当前 ${problem.chars} 字），请缩短`;
    case 'full':
      return `${problem.shared ? '' : '此会话的'}记忆已达上限（${countLimit(!!problem.shared)} 条），请先删除或合并几条`;
    case 'duplicate':
      return `已有内容相同的记忆 ${formatRef(problem.ref)}`;
    case 'missing': {
      const none = `${problem.shared ? '' : '此会话'}没有记忆 ${problem.refs.join('、')}`;
      return action === 'delete' ? `${none}，未删除任何记忆` : none;
    }
    case 'reply-limit':
      return `本次回复对记忆的改动已达上限（${perReply} 条）`;
    case 'date-mismatch':
      return dateMismatchText(problem.mismatches);
  }
}
