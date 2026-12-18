import { z } from 'zod';
import {
  defineTool,
  MemoryMergeConflict,
  ToolError,
  type ToolDefinition,
} from '../../core/index.js';
import { digestLimits, memoryLimits, mergeToolName } from './rules.js';
import type { MergeChanges, MergeInput, MergeOutcome, MergeProblem } from './service.js';

// 合并记忆的工具 merge_memories：只在合并的请求里有（核心的 runMemoryMerge），不在回复的工具清单里。规矩（核对快照、
// 检查、全有或全无的写入）在记忆的服务里，这里只把结果和原因写成给模型看的字。说明、参数说明、结果、报错的字是用户
// 逐字审过的（.grill/memory-digest/final.md），里面的数从 rules.ts 的常量填进去

const description =
  '此工具用于提交合并记忆的结果。全部改动一次执行；任一项不符合要求时全部不执行，并列出原因。';

/** 报错的第一行，下面每个问题一行 */
const problemsHead = '未执行任何改动：';

/** 往事、更新、删除都和现在一样 */
const unchangedText = '往事和记忆均未改动。';

/** 一处不合格写成给模型看的一句（不带开头的「- 」） */
export function mergeProblemText(problem: MergeProblem): string {
  switch (problem.code) {
    case 'digest-too-long':
      return `往事超过 ${digestLimits.maxChars} 字（当前 ${problem.chars} 字），请缩短`;
    case 'digest-empty':
      return '往事为空';
    case 'missing':
      return `此会话没有记忆 ${problem.refs.join('、')}`;
    case 'both':
      return `记忆 ${problem.ref} 不能同时更新和删除`;
    case 'too-long':
      return `记忆 ${problem.ref} 的内容超过 ${memoryLimits.maxChars} 字（当前 ${problem.chars} 字），请缩短`;
    case 'empty':
      return `记忆 ${problem.ref} 的内容为空；须删除时填写在 delete 中`;
    case 'uid-missing':
      return `记忆 ${problem.ref} 更新后缺少 uid ${problem.uid}，须照原文保留`;
    case 'duplicate':
      return `记忆 ${problem.ref} 与 ${problem.other} 内容相同`;
    case 'date-mismatch': {
      const pairs = problem.mismatches
        .map(({ date, weekday, actual }) => `${date} 是周${actual}，不是${weekday}`)
        .join('；');
      return `内容中的日期与星期不一致：${pairs}，请核对后重新填写`;
    }
  }
}

/**
 * 成功的那一句：为 0 的项省掉，往事没变时不写「往事已更新」，如「已合并：往事已更新，更新 2 条、删除 5 条记忆。」
 * 「已合并：更新 2 条记忆。」「已合并：往事已更新。」；什么都没变时是「往事和记忆均未改动。」
 */
export function mergeResultText({ digest, updated, deleted }: MergeChanges): string {
  if (!digest && updated === 0 && deleted === 0) return unchangedText;
  const counts = [
    ...(updated > 0 ? [`更新 ${updated} 条`] : []),
    ...(deleted > 0 ? [`删除 ${deleted} 条`] : []),
  ];
  const parts = [
    ...(digest ? ['往事已更新'] : []),
    ...(counts.length > 0 ? [`${counts.join('、')}记忆`] : []),
  ];
  return `已合并：${parts.join('，')}。`;
}

/**
 * 造 merge_memories：submit 交一次改动（一次合并里由调用方带着快照，见 MemoryMerger.submit）。冲突时抛核心的
 * MemoryMergeConflict（这次请求到此结束，不交给模型重交）；不合格时以错误结束，列出全部原因；成功时回那一句
 */
export function createMergeTool(
  submit: (input: MergeInput) => Promise<MergeOutcome>,
): ToolDefinition {
  return defineTool({
    name: mergeToolName,
    title: '合并记忆',
    description,
    input: z.object({
      digest: z
        .string()
        .describe(`合并后的往事全文，整体替换原有的往事，最多 ${digestLimits.maxChars} 字`),
      update: z
        .array(
          z.object({
            ref: z.string().describe('记忆的编号'),
            content: z.string().describe(`更新后的完整内容，最多 ${memoryLimits.maxChars} 字`),
          }),
        )
        .optional()
        .describe('删去事件片段后的记忆，每项为编号和更新后的完整内容；无需更新时不填写'),
      delete: z
        .array(z.string())
        .optional()
        .describe('整条并入往事、须删除的记忆的编号；无需删除时不填写'),
    }),
    history: 'full',
    async execute(input) {
      const outcome = await submit(input);
      if (outcome.ok) return mergeResultText(outcome.changes);
      if ('conflict' in outcome) throw new MemoryMergeConflict();
      throw new ToolError(
        [problemsHead, ...outcome.problems.map((problem) => `- ${mergeProblemText(problem)}`)].join(
          '\n',
        ),
      );
    },
  });
}
