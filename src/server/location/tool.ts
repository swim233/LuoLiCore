import { z } from 'zod';
import { defineTool, TextAndImages, type ToolDefinition } from '../../core/index.js';
import { parseDay } from './days.js';
import {
  historyDescription,
  historyParams,
  historyQueriedText,
  historyText,
  historyToolName,
  rangeText,
} from './history-texts.js';
import { recordsRange } from './records.js';
import {
  recordsDescription,
  recordsParams,
  recordsQueriedText,
  recordsText,
  recordsToolName,
} from './records-texts.js';
import { intervalMinutes, type LocationService } from './service.js';
import {
  defaultMinutes,
  intervalChangedText,
  intervalDescription,
  intervalResetText,
  intervalToolName,
  locatedText,
  locateDescription,
  locateToolName,
  locationText,
  nowhereText,
  reportedText,
  restoredAt,
} from './texts.js';

// 位置的四个工具（ADR-0041）：查询用户的位置，调整手机上报位置的间隔，查询用户到过哪里，逐条列出上报的点。什么时候给见 service.ts
// 的 withheld；字见 texts.ts、history-texts.ts、records-texts.ts

/** 查询位置的结果给界面的数据：只有是什么时候上报的，如「3 小时前上报」 */
type LocatedUi = { type: 'luoli-location'; reported: string };

/** 调整以后持续多少小时 */
const lasting = { min: 1, max: 24, default: 3 };

/** 位置那一层，执行时才取。没有开网页服务时没有：工具照样在清单里，只是哪个会话都不给 */
export type LocationToolDeps = () =>
  Pick<LocationService, 'locate' | 'adjustInterval' | 'recall' | 'records'> | undefined;

export function createLocationTools(location: LocationToolDeps): ToolDefinition[] {
  const service = () => {
    const found = location();
    if (!found) throw new Error('没有开网页服务，没有位置');
    return found;
  };
  const { min, max } = intervalMinutes;
  return [
    defineTool({
      name: locateToolName,
      title: '查询位置',
      description: locateDescription,
      input: z.object({}),
      history: 'full',
      summary: ({ ui }) => (ui as LocatedUi | undefined)?.reported,
      async execute(_input, { conversation, abortSignal }) {
        const located = await service().locate(conversation.id, abortSignal);
        // 位置只在这一次回复里给她看，不存；存下来的只有那一句，给人看的只有是什么时候上报的
        return new TextAndImages({
          text: locatedText,
          unsaved: located ? locationText(located) : nowhereText,
          ...(located
            ? {
                ui: { type: 'luoli-location', reported: reportedText(located) } satisfies LocatedUi,
              }
            : {}),
        });
      },
    }),
    defineTool({
      name: intervalToolName,
      title: '调整上报间隔',
      description: intervalDescription,
      input: z.object({
        minutes: z
          .int()
          .min(min)
          .max(max)
          .describe(
            `手机每隔多少分钟上报一次位置，${min} 至 ${max}。填写 ${defaultMinutes} 时立即恢复默认间隔，此时无需填写 hours。`,
          ),
        hours: z
          .int()
          .min(lasting.min)
          .max(lasting.max)
          .default(lasting.default)
          .describe(
            `调整后的间隔持续多少小时，${lasting.min} 至 ${lasting.max}，未填写时为 ${lasting.default}。`,
          ),
      }),
      history: 'full',
      summary: ({ input: { minutes }, output }) => {
        if (minutes === defaultMinutes) return `恢复为 ${defaultMinutes} 分钟`;
        const until = typeof output === 'string' ? restoredAt(output) : undefined;
        return until === undefined ? `${minutes} 分钟` : `${minutes} 分钟，至 ${until}`;
      },
      async execute({ minutes, hours }, { conversation }) {
        const until = await service().adjustInterval(conversation.id, { minutes, hours });
        return until ? intervalChangedText(minutes, until) : intervalResetText;
      },
    }),
    defineTool({
      name: historyToolName,
      title: '查询历史位置',
      description: historyDescription(true),
      describe: (tools) => historyDescription(tools.has(locateToolName)),
      input: z.object({
        from: z.string().describe(historyParams.from),
        to: z.string().optional().describe(historyParams.to),
      }),
      history: 'full',
      summary: ({ input: { from, to = from } }) =>
        [from, to].every((day) => parseDay(day)) ? rangeText(from.trim(), to.trim()) : undefined,
      async execute(query, { conversation, replyId, abortSignal }) {
        const found = await service().recall(
          { conversationId: conversation.id, replyId },
          query,
          abortSignal,
        );
        // 同查询位置：只在这一次回复里给她看，不存
        return new TextAndImages({ text: historyQueriedText, unsaved: historyText(found) });
      },
    }),
    defineTool({
      name: recordsToolName,
      title: '查询原始位置记录',
      description: recordsDescription(true),
      describe: (tools) => recordsDescription(tools.has(historyToolName)),
      input: z.object({
        from: z.string().describe(recordsParams.from),
        to: z.string().optional().describe(recordsParams.to),
      }),
      history: 'full',
      summary: ({ input }) => {
        const dates = recordsRange(input)?.dates;
        return dates && rangeText(dates.from, dates.to);
      },
      async execute(query, { conversation, replyId, removedTools }) {
        const found = await service().records(
          { conversationId: conversation.id, replyId, removedTools },
          query,
        );
        // 同查询位置：只在这一次回复里给她看，不存
        return new TextAndImages({ text: recordsQueriedText, unsaved: recordsText(found) });
      },
    }),
  ];
}
