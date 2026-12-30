import { z } from 'zod';
import {
  defineTool,
  formatRef,
  ToolError,
  type Task,
  type ToolDefinition,
} from '../../core/index.js';
import {
  monitorOf,
  monitorUntil,
  triggerOf,
  type MonitorDescription,
} from '../monitors/describe.js';
import type { MonitorStatus } from '../monitors/engine.js';
import {
  conditionLines,
  conditionText,
  matchStateText,
  modeText,
  monitorFacts,
  monitorLine,
  paramsText,
  serviceTitles,
  triggerWords,
  type ServiceTitles,
} from '../monitors/format.js';
import { discardMarker } from '../monitors/rules.js';
import { monitorInput, warningLines } from '../monitors/tools.js';
import type { ServiceInfo } from '../services/layer.js';
import { resultNotice } from '../services/tools.js';
import {
  describeSchedule,
  formatDue,
  formatShort,
  modeOf,
  scheduleKinds,
  taskModes,
  untilText,
} from './schedule.js';
import {
  maxActionChars,
  maxActiveTasks,
  typedTaskRef,
  type Created,
  type TaskService,
} from './service.js';
import { creatorOf } from './people.js';

// 任务工具（ADR-0010、ADR-0014）：建任务、列出任务、取消任务、改任务。由服务提供，接在插件的工具
// 后面一起装配，所有会话共用；只看、只取消、只改本会话的任务。检查不过都以错误结果告诉模型。
// 装上了服务时还能建、改监听任务（kind 多一种 monitor，多一个参数 monitor）；没装服务时 kind 没有 monitor，
// 也没有 monitor 参数

type Service = Pick<
  TaskService,
  'create' | 'list' | 'cancelIn' | 'update' | 'now' | 'monitorStatus'
>;

/** 监听：装上的服务（建、改监听任务的说明，结果里的服务、接口名称） */
type Monitors = { services: readonly ServiceInfo[] };

/**
 * 建任务、改任务里讲监听的部分：none 没有；full 能建、改监听任务；dispatched 是能分派 worker 时她自己的那一份，
 * 创建监听任务、改请求的接口和参数、条件要用到新的字段，都交给 worker（字是用户审过的）
 */
type MonitorPart = 'none' | 'full' | 'dispatched';

/**
 * 造四个任务工具，把任务服务传进去。给的是取服务的函数：工具在服务启动时就要装配，任务服务要等
 * 包过一层的存储建好才有，工具执行时才取。给了 monitors（装上了服务）时能建、改监听任务。
 * 没给 monitors、给了 services 时（装上了服务，但「测试监听」的开关关着，ADR-0023）：工具的定义和一个服务都
 * 没安装时相同，结果里的服务、接口名称照 services 写
 */
export function createTaskTools(
  service: () => Service,
  { monitors, services }: { monitors?: Monitors; services?: readonly ServiceInfo[] } = {},
): ToolDefinition[] {
  const titles = serviceTitles(monitors?.services ?? services ?? []);
  const part = monitors ? 'full' : 'none';
  return [
    createTaskTool(service, part, titles),
    listTasksTool(service, titles),
    cancelTaskTool(service),
    updateTaskTool(service, part, titles),
  ];
}

/**
 * 能分派 worker、装上了服务而且「测试监听」开着时，她自己的建任务、改任务：建不了监听任务，改监听任务时不讲文档。
 * worker 拿的仍是 createTaskTools 的那两个
 */
export function createDispatchedTaskTools(
  service: () => Service,
  { services }: Monitors,
): ToolDefinition[] {
  const titles = serviceTitles(services);
  return [
    createTaskTool(service, 'dispatched', titles),
    updateTaskTool(service, 'dispatched', titles),
  ];
}

/**
 * 四个任务工具的说明最后都加的这一句（ADR-0019）：编号只用来调工具。`#a3f9c2` 在 Telegram 里会被认成
 * 话题标签，所以不让她在对话里说编号
 */
const refOnlyForTools =
  '编号仅用于调用工具；与用户对话时用任务内容的简短说法指代任务，不要说出编号。';

/**
 * 界面摘要从结果里认任务的编号：新的（#a3f9c2）和换成随机编号之前的（t7）都认，历史里旧的结果照样
 * 出得来。摘要里不写编号（ADR-0019：面板上工具那一行前面是显示名，编号只给模型用），只用它认结果
 */
const resultRef = String.raw`(#[0-9a-f]{6}|t\d+)`;

/** 结果里的下次触发（历史里旧的结果是「下次到点」）：取「11-21 08:30」 */
const resultDue = /下次(?:到点|触发)：\d{4}-(\d{2}-\d{2} \d{2}:\d{2})/;

/**
 * 建任务的说明里讲处理方式的一行，接在「周期任务都要填 time」那一行后面（标记取 rules.ts 的那一处）。
 * 装上了服务时末尾多 createModeMonitorTail
 */
const createModeLine = `- mode：定时任务的处理方式，可选，未填写时为 reply。reply 触发你回复一次，照 action 去做，回复一律发出；decide 触发你回复一次，由你判断任务触发后得到的结果是否值得告知用户；不值得告知时仅回复 ${discardMarker}，此次回复不会发出，也不会保留在会话中。适用于「有货再告诉我」「下雨才提醒我」这类要求，判断标准写进 action，标记无需写进 action。`;

/** 装上了服务时，建任务说明里处理方式那一行末尾多的一句 */
const createModeMonitorTail = '监听任务的处理方式写在 monitor 里。';

/** 建任务的说明里讲结果的那一句（倒数第二行）：一个服务都没装上时，只有定时任务 */
const createResultLine =
  '结果给出任务的编号、下次触发的时间和周期，把时间和周期告诉要求创建任务的人。';

/** 装上了服务时换成这一句：监听任务的结果里没有下次触发和周期 */
export const createMonitorResultLine =
  '结果给出任务的编号和各项设置。把定时任务的时间和周期、监听任务的监听对象和间隔告诉要求创建任务的人。';

/**
 * 建任务的说明。能建监听任务时（full）：处理方式那一行末尾多一句，「每个会话最多……」那一行前面多一行监听任务，讲
 * 结果的那一句换掉。能分派时她自己的（dispatched）：同没有监听的，只在那一行的位置写交给 worker
 */
function createDescription(part: MonitorPart): string {
  const monitors = part === 'full';
  return [
    '此工具用于创建任务：到任务触发的时间，你会在此会话中收到一条 <event type="task">，须按事件正文中的任务内容执行。用户要求在某个时间提醒，或在某个时间、按某个周期做某件事时，使用此工具。',
    `- action：触发时要做什么，写成能单独看懂的一句话，写明对谁、做什么，最多 ${maxActionChars} 字。对谁用名字称呼，不写 uid，如「提醒小明交周报」。`,
    '- 时间都按服务器的时区，和 <message> 的 time 相同。kind 选一种：',
    '  - once：一次性，at 填触发的时刻，如 2026-11-10 09:00；不能是已过的时刻，最长为一年后。',
    '  - daily：每天；weekdays：每个工作日（周一到周五）；weekly：每周几，weekday 填 1–7（1 是周一，7 是周日）；monthly：每月几号，day 填 1–31，当月没有这一天时（如 31 号碰上 2 月）在当月的最后一天触发。',
    '  - 周期任务都要填 time（HH:mm），可选 until（YYYY-MM-DD，截止日期，含当天）。',
    monitors ? `${createModeLine}${createModeMonitorTail}` : createModeLine,
    '- 本次回复由多人的消息共同触发时，用 requested_by 写明是谁要求创建的：填 <message> 里的 uid，没有 uid 时填名字。',
    ...(part === 'none' ? [] : [monitors ? createMonitorLine : createDispatchedLine]),
    `- 每个会话最多 ${maxActiveTasks} 个进行中的任务；CLI 会话不能创建任务。修改任务时间或目的时请使用 update_task，不用取消再建。`,
    monitors ? createMonitorResultLine : createResultLine,
    refOnlyForTools,
  ].join('\n');
}

/** 装上了服务时，建任务的说明里讲监听任务的那一行 */
const createMonitorLine =
  '- 当 kind 为 monitor 时，代表此任务为监听任务：引擎将定时按照你的描述执行对应的请求，当需要执行监听类任务，如监听某地天气变化，监听某个外部变量时，创建此类任务。监听任务无需填写时间，仅可选填 until（YYYY-MM-DD，截止日期，含当天），过了截止日期任务自动结束、不另行通知；monitor 里写描述：先读 read_docs 的 monitor，用 try_monitor 测试通过再创建。';

/** 能分派 worker 时换成这一行 */
const createDispatchedLine = '- 创建监听任务时，使用 run_worker 交给 worker。';

const kindText =
  '任务类型：once 一次性；daily 每天；weekdays 每个工作日；weekly 每周几；monthly 每月几号';

/** 时间的几项（kind 之外），建任务、改任务写法相同 */
const timeFields = {
  at: z
    .string()
    .optional()
    .describe('仅 once 使用：触发的时刻，如 2026-11-10 09:00（按服务器的时区）'),
  time: z.string().optional().describe('周期任务使用：每次触发的时刻，格式 HH:mm，如 08:00'),
  weekday: z.number().int().optional().describe('仅 weekly 使用：1–7，1 为周一，7 为周日'),
  day: z.number().int().optional().describe('仅 monthly 使用：1–31'),
  until: z.string().optional().describe('周期任务可选：截止日期（含当天），格式 YYYY-MM-DD'),
};

/** 装上了服务时 until 的说明：监听任务也能填（ADR-0015） */
const monitorUntilText = '周期任务、监听任务可选：截止日期（含当天），格式 YYYY-MM-DD';

const createModeInput = z
  .enum(taskModes)
  .optional()
  .describe('定时任务的处理方式：reply 或 decide，未填写时为 reply');

const actionInput = z
  .string()
  .describe(
    `触发时要做什么：能单独看懂的一句话，写明对谁（用名字，不写 uid）、做什么，最多 ${maxActionChars} 字`,
  );
const requestedByInput = z
  .string()
  .optional()
  .describe(
    '本次回复由多人的消息共同触发时填写：是谁要求创建的，填 <message> 里的 uid，没有 uid 时填名字',
  );

const createInput = z.object({
  action: actionInput,
  kind: z.enum(scheduleKinds).describe(kindText),
  ...timeFields,
  mode: createModeInput,
  requested_by: requestedByInput,
});

/** 装上了服务时建任务的参数：kind 多一种 monitor，多一个参数 monitor；监听任务可以填 until */
const createMonitorInput = z.object({
  action: actionInput,
  kind: z
    .enum([...scheduleKinds, 'monitor'])
    .describe(`${kindText}；monitor 监听任务（填写 monitor，时间相关的参数仅可选填 until）`),
  ...timeFields,
  until: z.string().optional().describe(monitorUntilText),
  mode: createModeInput,
  monitor: monitorInput('task').optional(),
  requested_by: requestedByInput,
});

type CreateInput = z.output<typeof createMonitorInput>;

function createTaskTool(
  service: () => Service,
  part: MonitorPart,
  titles: ServiceTitles,
): ToolDefinition {
  return defineTool({
    name: 'create_task',
    title: '创建任务',
    description: createDescription(part),
    input: (part === 'full' ? createMonitorInput : createInput) as typeof createMonitorInput,
    history: 'full',
    // 时间和任务内容（有结果时时间取结果里的下次触发）；不写编号
    summary: ({ input, output }) => {
      const due = typeof output === 'string' ? resultDue.exec(output)?.[1] : undefined;
      const timing = input.kind === 'monitor' ? monitorTiming(input.monitor, titles) : undefined;
      return [due ?? timing ?? timingOf(input), input.action].filter(Boolean).join(' · ');
    },
    async execute(input: CreateInput, ctx) {
      const result = await service().create({
        conversationId: ctx.conversation.id,
        triggers: ctx.triggers,
        action: input.action,
        kind: input.kind,
        at: input.at,
        time: input.time,
        weekday: input.weekday,
        day: input.day,
        until: input.until,
        ...(input.mode === undefined ? {} : { mode: input.mode }),
        ...(input.monitor === undefined ? {} : { monitor: input.monitor }),
        requestedBy: input.requested_by,
        signal: ctx.abortSignal,
      });
      if (!result.ok) throw new ToolError(result.error);
      const { task } = result;
      const monitor = monitorOf(task);
      if (monitor) {
        return [
          ...noticeLines(result),
          ...headLines(`已创建监听任务 ${formatRef(task.ref)}`, result),
          `任务内容：${task.action}`,
          ...monitorFacts(monitor, titles, monitorUntil(task)),
          ...fetchedLines(result, monitor, part),
        ].join('\n');
      }
      return [
        `已创建任务 ${formatRef(task.ref)}。`,
        `下次触发：${formatDue(new Date(task.nextDueAt!))}`,
        `周期：${describeSchedule(task.schedule, service().now())}`,
        `处理方式：${modeText(modeOf(task.schedule))}`,
      ].join('\n');
    },
  });
}

/** 这一次建、改的时候重新查过（建任务、换来源、改触发规则、条件成立的任务改了条件） */
const fetchedNow = ({ existing, condition }: Created) =>
  existing !== undefined || condition !== undefined;

/**
 * 结果里有服务返回的数据时（警告里的键名、已经成立时符合的条目），开头照试跑的做法加一行：下面有服务
 * 返回的数据，只当数据看
 */
function noticeLines(result: Created): string[] {
  const { warnings = [], condition } = result;
  return fetchedNow(result) && (warnings.length > 0 || (condition?.matched.length ?? 0) > 0)
    ? [resultNotice]
    : [];
}

/**
 * 结果的第一行（「已创建监听任务 #a3f9c2」「已修改任务 #0b71de」）：重新查过、取条目有警告的，照试跑的做法
 * 写「…，但有 N 个警告：」，警告紧跟其后；没有时照旧以句号结尾
 */
function headLines(head: string, result: Created): string[] {
  const { warnings = [] } = result;
  return fetchedNow(result) && warnings.length > 0 ? warningLines(head, warnings) : [`${head}。`];
}

/**
 * 重新查过时结果的最后几行：新条目的任务已有几条（不算新的；一条都没有时换一句说法）；条件成立的任务
 * 当前成立没有（已经成立时连同符合的条目）
 */
function fetchedLines(
  { existing, condition }: Created,
  monitor: MonitorDescription,
  part: MonitorPart,
): string[] {
  if (condition) return conditionLines(condition, monitor, part === 'dispatched');
  if (existing === undefined) return [];
  return [
    existing === 0
      ? '当前没有条目；之后出现新条目时触发。'
      : `当前已有 ${existing} 条，视为已存在，不会触发；之后出现新条目时才触发。`,
  ];
}

/** 还没有结果时，界面摘要里监听任务的「时间」：「监听 · 服务的名称 · 接口的名称」 */
function monitorTiming(monitor: unknown, titles: ServiceTitles): string {
  const { service, endpoint } = (monitor ?? {}) as { service?: unknown; endpoint?: unknown };
  if (typeof service !== 'string' || typeof endpoint !== 'string') return '监听';
  const named = titles(service, endpoint);
  return `监听 · ${named.service} · ${named.endpoint}`;
}

function listTasksTool(service: () => Service, titles: ServiceTitles): ToolDefinition {
  return defineTool({
    name: 'list_tasks',
    title: '列出任务',
    description: [
      '此工具用于列出此会话进行中的任务：任务的编号、任务内容、周期、下次触发的时间、创建人。有人问起有哪些任务，或者需要取消、修改任务但不知道编号时使用此工具。',
      refOnlyForTools,
    ].join('\n'),
    input: z.object({}),
    history: 'full',
    // 还没有结果、出错时没有摘要（「列出任务」显示名已经说了）
    summary: ({ output }) => {
      if (typeof output !== 'string') return undefined;
      const count = /有 (\d+) 个/.exec(output)?.[1];
      return count === undefined ? '没有任务' : `${count} 个任务`;
    },
    async execute(_input, ctx) {
      const result = await service().list(ctx.conversation.id);
      if (!result.ok) throw new ToolError(result.error);
      if (result.tasks.length === 0) return '此会话没有进行中的任务';
      const now = service().now();
      return [
        `此会话有 ${result.tasks.length} 个进行中的任务：`,
        ...result.tasks.map(
          (task) => `- ${taskLine(task, now, titles, service().monitorStatus(task.id))}`,
        ),
      ].join('\n');
    },
  });
}

function cancelTaskTool(service: () => Service): ToolDefinition {
  return defineTool({
    name: 'cancel_task',
    title: '取消任务',
    description: [
      '此工具用于取消此会话中一个进行中的任务，取消后不再触发。task 填任务的编号，如 #a3f9c2；不知道编号时先调用 list_tasks。',
      refOnlyForTools,
    ].join('\n'),
    input: z.object({ task: z.string().describe('任务的编号，如 #a3f9c2') }),
    history: 'full',
    // 有结果时是任务内容；还没有结果、出错时不知道任务内容，写她填的编号
    summary: ({ input, output }) => {
      // 历史里有改文案之前的说法（已取消 t1：…）和换成随机编号之前的编号，新旧都认。
      // 结果只有这一句，任务内容里可能有换行（摘要会把换行压成空格），所以取到末尾
      const done =
        typeof output === 'string'
          ? new RegExp(`^已取消(?:任务)? ${resultRef}：(.*)$`, 's').exec(output)
          : null;
      return done ? done[2] : typedTaskRef(input.task);
    },
    async execute({ task }, ctx) {
      const result = await service().cancelIn(ctx.conversation.id, task);
      if (!result.ok) throw new ToolError(result.error);
      return `已取消任务 ${formatRef(result.task.ref)}：${result.task.action}`;
    },
  });
}

/**
 * 改任务的说明里讲处理方式的一行（一个服务都没装上时）：说明里不提监听，同建任务的说明
 */
const updateModeLine = '- 修改处理方式：填 mode，写法同 create_task。';

/** 装上了服务时换成这一行：多说监听任务的处理方式在哪里改 */
const updateModeMonitorLine =
  '- 修改处理方式：填 mode，写法同 create_task；监听任务的处理方式在 monitor 里修改。';

/**
 * 改任务的说明。能改监听任务时：处理方式那一行换掉，「任务内容、时间和处理方式至少修改一项」那一行前面多一行监听任务
 */
function updateDescription(part: MonitorPart): string {
  return [
    '此工具用于修改此会话中一个进行中的任务：修改任务内容、时间或处理方式。有人要调整任务的时间或内容时使用此工具，不用取消再建。task 填任务的编号，如 #a3f9c2；不知道编号时先调用 list_tasks。',
    '- 仅修改任务内容：只填 action，时间和下次触发的时间不变。',
    '- 修改时间：时间整体替换，kind 必填，并填写该类型需要的参数，写法同 create_task（once 填 at；周期任务填 time，weekly 另填 weekday，monthly 另填 day，可选 until）；下次触发的时间从当前时刻重新计算。一次性任务和周期任务可以互相转换。',
    part === 'none' ? updateModeLine : updateModeMonitorLine,
    ...(part === 'none' ? [] : [part === 'full' ? updateMonitorLine : updateDispatchedLine]),
    '- 任务内容、时间和处理方式至少修改一项。创建人、触发时引用的消息不变。',
    '结果给出修改后的任务：编号、任务内容、下次触发的时间和周期，把任务内容、时间和周期告诉要求修改的人。',
    refOnlyForTools,
  ].join('\n');
}

/** 装上了服务时，改任务的说明里讲监听任务的那一行 */
const updateMonitorLine =
  '- 监听任务：monitor 里仅填写要修改的字段，修改的规则见 read_docs 的 monitor「创建之后」。';

/** 能分派 worker 时换成这一行 */
const updateDispatchedLine =
  '- 监听任务：monitor 里仅填写要修改的字段，如间隔、条件、处理方式；修改请求的接口或参数，或条件需要用到原条件以外的字段时，使用 run_worker 交给 worker。';

const updateFields = {
  task: z.string().describe('要修改的任务的编号，如 #a3f9c2'),
  action: z
    .string()
    .optional()
    .describe(
      `修改后触发时要做什么，不修改时无需填写：能单独看懂的一句话，写明对谁（用名字，不写 uid）、做什么，最多 ${maxActionChars} 字`,
    ),
  kind: z
    .enum(scheduleKinds)
    .optional()
    .describe(`修改时间时必填，不修改时间时无需填写。${kindText}`),
  ...timeFields,
  mode: z
    .enum(taskModes)
    .optional()
    .describe('修改后的处理方式（仅定时任务）：reply 或 decide，不修改时无需填写'),
};

const updateInput = z.object(updateFields);

/** 装上了服务时改任务的参数：多一个 monitor（只写要改的字段）；until 能填 null（去掉监听任务的截止日期） */
const updateMonitorInput = z.object({
  ...updateFields,
  until: z
    .string()
    .nullable()
    .optional()
    .describe(`${monitorUntilText}；监听任务填 null 为去掉截止日期`),
  monitor: monitorInput('update').optional(),
});

/** 能分派 worker 时她自己的：同上，monitor 的说明里不提她没有的工具 */
const updateDispatchedInput = updateMonitorInput.extend({
  monitor: monitorInput('update', { serviceTools: false }).optional(),
});

const updateInputs = {
  none: updateInput,
  full: updateMonitorInput,
  dispatched: updateDispatchedInput,
} satisfies Record<MonitorPart, z.ZodType>;

type UpdateInput = z.output<typeof updateMonitorInput>;

function updateTaskTool(
  service: () => Service,
  part: MonitorPart,
  titles: ServiceTitles,
): ToolDefinition {
  return defineTool({
    name: 'update_task',
    title: '修改任务',
    description: updateDescription(part),
    input: updateInputs[part] as typeof updateMonitorInput,
    history: 'full',
    // 时间和任务内容（有结果时取结果里的下次触发和任务内容，还没有结果、出错时取她填的）；不写编号。
    // 两样都没有（只改了监听的描述、截止日期）时写编号
    summary: ({ input, output }) => {
      const text = typeof output === 'string' ? output : '';
      // 历史里的结果有改文案之前的说法（已改任务、下次到点、做什么）和换成随机编号之前的编号，新旧都认。
      // 监听任务的结果开头可能多一行说明（服务返回的数据），第一行也可能是「…，但有 N 个警告：」
      const ref = new RegExp(`^已(?:修)?改任务 ${resultRef}[。，]`, 'm').exec(text)?.[1];
      if (ref === undefined) {
        const { kind } = input;
        const timing = kind === undefined ? undefined : timingOf({ ...input, kind });
        return (
          [timing, input.action?.trim()].filter(Boolean).join(' · ') || typedTaskRef(input.task)
        );
      }
      const due = resultDue.exec(text)?.[1];
      const action = /^(?:做什么|任务内容)：(.*)$/m.exec(text)?.[1];
      return [due, action].filter(Boolean).join(' · ') || ref;
    },
    async execute(input: UpdateInput, ctx) {
      const result = await service().update({
        conversationId: ctx.conversation.id,
        ref: input.task,
        action: input.action,
        kind: input.kind,
        at: input.at,
        time: input.time,
        weekday: input.weekday,
        day: input.day,
        until: input.until,
        ...(input.mode === undefined ? {} : { mode: input.mode }),
        ...(input.monitor === undefined ? {} : { monitor: input.monitor }),
        signal: ctx.abortSignal,
      });
      if (!result.ok) throw new ToolError(result.error);
      const { task } = result;
      const monitor = monitorOf(task);
      if (monitor) {
        return [
          ...noticeLines(result),
          ...headLines(`已修改任务 ${formatRef(task.ref)}`, result),
          `任务内容：${task.action}`,
          ...monitorFacts(monitor, titles, monitorUntil(task)),
          ...(fetchedNow(result)
            ? [
                triggerOf(monitor) === 'match' ? '已重新判断条件：' : '已更换数据来源：',
                ...fetchedLines(result, monitor, part),
              ]
            : []),
        ].join('\n');
      }
      return [
        `已修改任务 ${formatRef(task.ref)}。`,
        `任务内容：${task.action}`,
        `下次触发：${formatDue(new Date(task.nextDueAt!))}`,
        `周期：${describeSchedule(task.schedule, service().now())}`,
        `处理方式：${modeText(modeOf(task.schedule))}`,
      ].join('\n');
    },
  });
}

/**
 * 列出任务时的一行；监听任务写出盯的是什么、多久查一次、只要哪些、处理方式、截止日期、上次检查。
 * 定时任务自行决定时在下次触发后面多一项「自行决定」，触发回复的不写
 */
function taskLine(
  task: Task,
  now: Date,
  titles: ServiceTitles,
  status: MonitorStatus | undefined,
): string {
  const who = `由${creatorOf(task)}创建`;
  const monitor = monitorOf(task);
  if (monitor) {
    const words = monitorWords(monitor, titles, status, task, now);
    return `${formatRef(task.ref)}：${task.action}（${words}，${who}）`;
  }
  const next =
    task.nextDueAt === undefined ? '' : `，下次触发 ${formatDue(new Date(task.nextDueAt))}`;
  const mode = modeOf(task.schedule) === 'decide' ? `，${modeText('decide')}` : '';
  return `${formatRef(task.ref)}：${task.action}（${describeSchedule(task.schedule, now)}${next}${mode}，${who}）`;
}

/**
 * 监听任务写成一串：「监听 · 出现新条目时触发 · 每 10 分钟执行一次 · 和风天气 · 天气预警 · 参数 … ·
 * 监听范围 … · 触发回复 · 到 11-22 为止 · 上次执行 …」；没有截止日期时没有「到 … 为止」。
 * 条件成立的任务最后写状态（见 matchWords）
 */
function monitorWords(
  monitor: MonitorDescription,
  titles: ServiceTitles,
  status: MonitorStatus | undefined,
  task: Task,
  now: Date,
): string {
  const params = paramsText(monitor.params);
  const until = monitorUntil(task);
  return [
    '监听',
    triggerWords(monitor),
    monitorLine(monitor, titles),
    ...(params ? [`参数 ${params}`] : []),
    monitor.where ? `监听范围 ${conditionText(monitor.where)}` : '监听范围不限',
    modeText(monitor.mode),
    ...(until === undefined ? [] : [untilText(until, now)]),
    ...(triggerOf(monitor) === 'match'
      ? matchWords(status, monitor.rearm_minutes, task.lastDueAt)
      : [checkedText(status)]),
  ].join(' · ');
}

/** 最近一次查通时 items 的路径不存在：新条目、条件成立的任务都这样写 */
const itemsMissingText = 'items 的路径在返回数据中不存在，按 0 条处理';

/** 正在执行失败：从什么时候起、最近一次的原因 */
function failingText({ since, reason }: { since: string; reason: string }): string {
  return `自 ${formatShort(new Date(since))} 起执行失败：${reason}`;
}

/**
 * 条件成立的任务（ADR-0015）最后那几项：当前成立没有、从什么时候起（等重新待命时写明）、上次执行取到几条
 * 几条符合（路径不存在时写法同新条目的任务）、上次触发；正在执行失败时写失败前成立没有和失败的情况；
 * 还没有状态（对账补上的）时写待下次执行后确定
 */
function matchWords(
  status: MonitorStatus | undefined,
  rearmMinutes: number | undefined,
  lastDueAt: string | undefined,
): string[] {
  const state = status?.match;
  const parts: string[] = [];
  if (status?.failing) {
    parts.push(
      !state
        ? '条件状态待下次执行后确定'
        : state.matching
          ? '执行失败前条件成立'
          : '执行失败前条件不成立',
      failingText(status.failing),
    );
  } else if (state) {
    const at = formatShort(new Date(status?.lastCheckedAt ?? state.since));
    parts.push(
      matchStateText(state, rearmMinutes),
      status?.itemsMissing
        ? `上次执行 ${at}，${itemsMissingText}`
        : `上次执行 ${at}，${state.total} 条中 ${state.matched} 条符合`,
    );
  } else {
    parts.push('条件状态待下次执行后确定');
  }
  parts.push(lastDueAt ? `上次触发 ${formatShort(new Date(lastDueAt))}` : '尚未触发');
  return parts;
}

/**
 * 检查的情况：查不到（从什么时候起、原因）、上次检查正常（查通了但 items 的路径不存在时写明）、
 * 还没查过
 */
function checkedText(status: MonitorStatus | undefined): string {
  if (status?.failing) return failingText(status.failing);
  if (status?.lastCheckedAt) {
    const outcome = status.itemsMissing ? itemsMissingText : '正常';
    return `上次执行 ${formatShort(new Date(status.lastCheckedAt))}，${outcome}`;
  }
  return '尚未执行';
}

/** 还没有结果时，界面摘要里的时间：照参数写个大概 */
function timingOf(
  input: Pick<CreateInput, 'kind' | 'at' | 'time' | 'weekday' | 'day'>,
): string | undefined {
  const names: Record<string, string> = {
    daily: '每天',
    weekdays: '每个工作日',
    weekly: `每周${input.weekday ?? ''}`,
    monthly: `每月 ${input.day ?? ''} 号`,
  };
  if (input.kind === 'once') return input.at?.trim().slice(5) || undefined;
  return [names[input.kind], input.time].filter(Boolean).join(' ') || undefined;
}
