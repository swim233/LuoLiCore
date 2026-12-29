import { z } from 'zod';
import { defineTool, ToolError, type ToolDefinition } from '../../core/index.js';
import type { ServiceLayer } from '../services/layer.js';
import { resultNotice } from '../services/tools.js';
import { typedTaskRef, type TaskService } from '../tasks/service.js';
import { problemList, triggerOf, type MonitorPurpose } from './describe.js';
import { defaultFeedItems, maxFeedItems, type FeedLimits } from './feed.js';
import { itemText, titleOf } from './format.js';
import { fieldPaths } from './items.js';
import { monitorFields, monitorOps, requiredText, type MonitorField } from './rules.js';
import { fetchFailureText, runTrial, type TrialResult } from './trial.js';

// 监听的工具（ADR-0014）：试跑 try_monitor、查动态 read_feed。由洛璃服务提供，装上了服务时才有

/** 试跑结果里写全的条数，其余只列标题 */
const shownItems = 5;

const scalar = z.union([z.string(), z.number(), z.boolean()]);

/**
 * 描述里每个字段在工具参数里的类型。where 是递归的结构，有的模型接口不认递归的参数结构，
 * 这里不展开，当成一个对象，由代码校验（describe.ts）。trigger、mode 写成字符串：写错的值也能进来，
 * 由代码说明能填哪几种
 */
const fieldTypes = {
  service: z.string(),
  endpoint: z.string(),
  params: z.record(z.string(), scalar),
  interval_minutes: z.number(),
  trigger: z.string(),
  items: z.string(),
  key: z.string(),
  where: z.record(z.string(), z.unknown()),
  rearm_minutes: z.number(),
  title: z.string(),
  show: z.array(z.string()),
  mode: z.string(),
} satisfies Record<MonitorField, z.ZodType>;

/** 随触发规则定要不要填的字段（key、where、rearm_minutes）：说明后面带上表里「必填」那一列 */
const byTrigger: ReadonlySet<string> = new Set(['newOnly', 'matchRequired', 'matchOptional']);

/** where 的写法：看不了元文档的那一份参数说明里用 */
const whereSyntax = `。整体替换原有的条件，须填写完整；原有的条件见 list_tasks。单个条件写作 { "field": 字段的路径, "op": 比较方式, "value": 值 }，op 为 ${monitorOps.map(({ op }) => op).join('、')} 之一，in 的 value 为数组；多个条件写作 { "all": [条件, …] }（全部满足）或 { "any": [条件, …] }（满足任意一个）`;

/**
 * 工具参数里的 monitor：字段的说明取自 rules.ts 的字段表（只用短说明 text，范围的要求 range 只在
 * 元文档和报错里）。试跑时必填的是表里的「必填」，
 * 「建任务时必填」的可以不写；建任务时两样都必填；随触发规则定的（key、where、rearm_minutes）在结构上
 * 都不必填，由代码校验，说明后面带上什么时候要填。改任务（update）时都可以不写，只写要改的，
 * 不是「必填」「建任务时必填」的字段（params、trigger、key、where、rearm_minutes）写 null 是去掉。
 * serviceTools 为 false 时（只用于改任务：能分派 worker 时她自己的那一份）说明里不提读文档、调服务，她没有这两个工具；
 * where 的写法直接写在说明里
 */
export function monitorInput(
  purpose: MonitorPurpose | 'update',
  { serviceTools = true }: { serviceTools?: boolean } = {},
) {
  const shape = Object.fromEntries(
    monitorFields.map(({ name, required, text: fieldText }) => {
      const text = name === 'params' && !serviceTools ? '接口的参数' : fieldText;
      const type: z.ZodType = fieldTypes[name];
      const rule = byTrigger.has(required) ? `（${requiredText[required]}）` : '';
      if (purpose === 'update') {
        const syntax = name === 'where' && !serviceTools ? whereSyntax : '';
        return required === 'yes' || required === 'task'
          ? [name, type.optional().describe(text)]
          : [
              name,
              type
                .nullable()
                .optional()
                .describe(`${text}${rule}${syntax}。填 null 表示去掉此字段`),
            ];
      }
      const needed = required === 'yes' || (required === 'task' && purpose === 'task');
      const note = required === 'task' && purpose === 'try' ? '（创建任务时必填，测试时可选）' : '';
      return [name, (needed ? type : type.optional()).describe(`${text}${note}${rule}`)];
    }),
  );
  return z
    .object(shape)
    .describe(
      purpose === 'update'
        ? `监听任务的描述中要修改的字段，仅填写要修改的${serviceTools ? '；各字段的写法见 read_docs 的 monitor' : ''}`
        : '监听任务的描述，各字段的写法见 read_docs 的 monitor',
    );
}

const tryDescription = [
  '此工具用于测试监听任务的描述：按描述实际执行一次请求（计入此服务当天的请求次数），返回获取到的条目数、每个条目有哪些字段、哪些条目符合 where。trigger 为 match 时还会说明条件当前是否成立。',
  '创建监听任务前先用此工具测试，有问题就修改后重新测试；测试通过后再用 create_task 创建（kind 填 monitor）。描述的写法见 read_docs 的 monitor。',
  'CLI 会话不能创建监听任务，无需测试。',
].join('\n');

/**
 * 造试跑的工具：服务层，和检查会话的函数（能建任务的会话才能试；不能时返回说明，如 CLI 会话）
 */
export function createTryMonitorTool({
  layer,
  checkConversation,
}: {
  layer: Pick<ServiceLayer, 'services' | 'check' | 'call'>;
  checkConversation: (conversationId: string | undefined) => Promise<string | undefined>;
}): ToolDefinition {
  return defineTool({
    name: 'try_monitor',
    title: '测试监听',
    description: tryDescription,
    input: z.object({ monitor: monitorInput('try') }),
    timeoutMs: 30_000,
    summary: ({ input }) => {
      const { service, endpoint } = (input.monitor ?? {}) as {
        service?: string;
        endpoint?: string;
      };
      const info = layer.services.find(({ name }) => name === service);
      const endpointTitle = info?.endpoints.find(({ id }) => id === endpoint)?.title ?? endpoint;
      // 服务和接口的名称；前面不写「测试」（显示名已经说了）
      return [info?.title ?? service, endpointTitle].filter(Boolean).join(' · ');
    },
    async execute({ monitor }, ctx) {
      const rejected = await checkConversation(ctx.conversation.id);
      if (rejected) throw new ToolError(rejected);
      const result = await runTrial(layer, monitor, { purpose: 'try', signal: ctx.abortSignal });
      if (!result.ok) throw new ToolError(failureText(result));
      return trialText(result);
    },
  });
}

/**
 * 条件成立的任务试跑时「获取到…」那一句（ADR-0015）：取到几条（单个对象时标出）、几条符合、条件当前
 * 成立没有
 */
function matchCountText(total: number, fit: number, single: boolean): string {
  if (total === 0) return '获取到 0 条，条件当前不成立。';
  const got = single ? '获取到 1 条（单个对象）' : `获取到 ${total} 条`;
  return `${got}，其中 ${fit} 条符合 where，条件当前${fit > 0 ? '成立' : '不成立'}。`;
}

/** 试跑没通过：是哪一步、为什么 */
function failureText(result: Extract<TrialResult, { ok: false }>): string {
  if (result.step === 'describe') {
    return `测试未通过：描述有问题，请修改后重新测试。\n${problemList(result.error.split('\n'))}`;
  }
  return `测试未通过：${fetchFailureText(result)}`;
}

/**
 * 有警告时结果开头的几行：第一行是「已经做成的事，但有 N 个警告：」，警告逐条紧跟其后（试跑、建、
 * 换来源的结果都这样写，警告不排在最后）
 */
export function warningLines(head: string, warnings: readonly string[]): string[] {
  return [
    `${head}，但有 ${warnings.length} 个警告：`,
    ...warnings.map((warning) => `- ${warning}`),
  ];
}

/**
 * 试跑通过：取到几条、几条符合，字段，前几条的内容，最后告诉她可以建。有警告时第一行写数量、警告紧跟
 * 其后，再写取到几条（0 条时「当前没有条目……」接在同一行）
 */
function trialText(result: Extract<TrialResult, { ok: true }>): string {
  const { monitor, items, matched, warnings, single } = result;
  const filtered = monitor.where !== undefined;
  const fit = matched.filter(Boolean).length;
  const count =
    triggerOf(monitor) === 'match'
      ? matchCountText(items.length, fit, single)
      : items.length === 0
        ? '获取到 0 条。'
        : filtered
          ? `获取到 ${items.length} 条，其中 ${fit} 条符合 where。`
          : `获取到 ${items.length} 条（未填写 where，全部符合）。`;
  const fields =
    items.length > 0
      ? `条目的字段（取自第一条）：${fieldPaths(items[0]!.data).join('、')}`
      : '当前没有条目，无法核对字段，以文档为准。';
  const lines = [resultNotice];
  if (warnings.length === 0) lines.push(`测试通过。${count}`, fields);
  else if (items.length > 0) lines.push(...warningLines('测试通过', warnings), count, fields);
  else lines.push(...warningLines('测试通过', warnings), `${count}${fields}`);
  if (items.length > 0) {
    const mark = (index: number) => (filtered ? (matched[index] ? '（符合）' : '（不符合）') : '');
    lines.push('---');
    const full = items.slice(0, shownItems).map((item, index) => {
      return `第 ${item.position} 条${mark(index)}：\n${itemText(item.data, monitor)}`;
    });
    lines.push(full.join('\n\n'));
    const rest = items.slice(shownItems);
    if (rest.length > 0) {
      lines.push(
        '',
        `其余 ${rest.length} 条仅列标题：`,
        ...rest.map(
          (item, index) =>
            `- 第 ${item.position} 条${mark(index + shownItems)}：${titleOf(item.data, monitor)}`,
        ),
      );
    }
    lines.push('---');
  }
  const missing = (['interval_minutes', 'mode'] as const).filter(
    (name) => monitor[name] === undefined,
  );
  lines.push(
    `可以用 create_task 创建此监听任务：kind 填 monitor，monitor 填这份描述${
      missing.length > 0 ? `（创建时还需填写 ${missing.join('、')}）` : ''
    }。`,
  );
  return lines.join('\n');
}

const readFeedDescription = [
  '此工具用于查看监听任务已保存的条目。引擎每次执行时会保存获取到的新条目，创建任务时已存在的条目也在其中，任务取消后仍保留。',
  '事件里仅列出标题的条目、之前触发过的内容、「最近有过什么」这类问题，用此工具查看；此工具不向服务发起请求。',
  '仅能查看此会话的监听任务，task 填任务的编号，如 #a3f9c2。结果由新到旧，仅包含符合监听范围（where）的条目，每个条目给出标题和 show 的字段。',
].join('\n');

/**
 * 造查动态的工具：只读 feeds.db 和任务表（经任务服务的 readFeed），不发请求。limits 是几道上限，
 * 测试里换小。dispatching 是能分派 worker 时她自己的那一份：结果里不叫她用 call_service（见 feedText）
 */
export function createReadFeedTool({
  tasks,
  limits,
  dispatching = false,
}: {
  tasks: () => Pick<TaskService, 'readFeed'>;
  limits?: FeedLimits;
  dispatching?: boolean;
}): ToolDefinition {
  return defineTool({
    name: 'read_feed',
    title: '查看动态',
    description: readFeedDescription,
    input: z.object({
      task: z.string().describe('监听任务的编号，如 #a3f9c2'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(maxFeedItems)
        .optional()
        .describe(`返回的条目数，1 到 ${maxFeedItems}，默认为 ${defaultFeedItems}`),
      before: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('仅返回序号小于此值的条目，用于接着查看更早的条目；未填写时从最新的开始'),
    }),
    summary: ({ input, output }) => {
      // 有结果时取结果里的编号（「监听任务 #a3f9c2 …」，历史里旧的结果是 t7）；还没有结果时照她填的写
      // 只写编号（前面不写「条目」）；还没有结果、出错时照她填的写（认不出的照原样，同取消任务）
      const shown =
        typeof output === 'string' ? /监听任务 (#[0-9a-f]{6}|t\d+)/.exec(output)?.[1] : undefined;
      return shown ?? typedTaskRef(input.task);
    },
    async execute({ task, limit, before }, ctx) {
      const result = await tasks().readFeed(ctx.conversation.id, task, {
        limit,
        before,
        ...(limits ? { limits } : {}),
        ...(dispatching ? { dispatching } : {}),
      });
      if (!result.ok) throw new ToolError(result.error);
      return result.text;
    },
  });
}
