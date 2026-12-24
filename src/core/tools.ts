import type { TextStreamPart, ToolExecutionOptions, ToolSet } from 'ai';
import type { z } from 'zod';
import { errorKind, summarizeError } from './errors.js';
import type { FileStore } from './files.js';
import type { Logger } from './logger.js';
import type { Trigger, Usage } from './message.js';
import type { ConversationStore, ToolCall } from './storage/types.js';
import {
  storeToolContent,
  TextAndImages,
  toolContentImages,
  toolContentText,
  toolModelOutput,
  type TransientImages,
} from './tool-content.js';

/**
 * 工具执行时拿到的上下文。只往里加字段：以后的能力（读本会话、平台操作……）都作为新字段
 * 加进来，已有的工具不用改（ADR-0006）
 */
export type ToolContext<ENV extends string = string> = {
  /**
   * 这次回复所在的会话：id 是存储里的会话 id（创建会话时没给就没有），
   * title 是这次回复所在段的会话名称（与 system 里的一致，没有名称时没有）
   */
  conversation: { id?: string; title?: string };
  /**
   * 这次回复的 id（日志里的 replyId，也是写进历史的助手消息的 id）。同一次回复里各步、各个工具调用
   * 拿到的都是它，下一次回复是新的；工具据此按回复计数（如一次回复最多改几条记忆）。worker 里的工具拿到的是派它的
   * 那次回复的 id，不是 worker 自己的：这类上限她和她这次派的 worker 合在一起算
   */
  replyId: string;
  /**
   * 这次工具调用的 id（回复流里这个调用各段的 toolCallId）：前端据此把工具做的事和流里这个调用对上（如发送文件
   * 时等前端把调用之前的话发出去，ADR-0024）。核心执行工具时总是给；测试里自己拼的上下文可以没有
   */
  toolCallId?: string;
  /**
   * 这次调用在哪种请求里（ADR-0026）：reply 是回复，curate 是切段时写摘要之前的那次整理记忆（replyId 是这次整理
   * 的 id，triggers 是空的），merge 是合并往事（replyId 是这次合并的 id，triggers 是空的，会话没有名称），worker 是
   * 一个 worker（replyId、会话、triggers 都是派它的那次回复的，见 worker.ts）。核心执行工具时总是给；测试里自己拼的
   * 上下文可以没有
   */
  purpose?: ToolPurpose;
  /**
   * 在 worker 里时是这个 worker 自己的 id（日志、工具调用表里的 replyId）；别的请求里没有。上面的 replyId 是派它的
   * 那次回复的，要分清是她还是哪一个 worker 时看它（如一张图谁看过）
   */
  workerId?: string;
  /**
   * 触发这次回复的消息（触发者），回复时由前端给出，按先后排；合并回复时可能有几项，
   * 没给时为空（如任务到点的回复、测试）。只读：同一次回复的工具拿到的是同一份冻结的副本
   */
  triggers: readonly Trigger[];
  /**
   * 除了上面的触发者，还有不是人说的事件引起了这次回复（任务到点、监听查到东西等）。核心不认识是什么事件，由调用方说
   * （ReplyOptions 的 eventTriggered）。只听某个人的工具据此知道这次回复不全是那个人引起的
   */
  eventTriggered?: true;
  /**
   * 回复前问到的要求（ReplyPreparation 的 removeTools，如插件的钩子）里这一次不带的工具，只有名字。另给别的请求配
   * 工具的工具（派 worker 的）照样去掉它们。只有回复里有，没有去掉的时候没有
   */
  removedTools?: readonly string[];
  /**
   * 工具自己请求了模型时（派 worker 的），报告花了多少 token。同一次回复里各次报告的加起来，单独写进这条助手消息的
   * metadata（MessageMetadata 的 toolUsage），不算进回复自己的 usage。只有回复里有
   */
  reportUsage?: (usage: Usage) => void;
  /**
   * 这一步里模型一起发出的调用的工具名，按先后排，含这一次；这一步的第一个工具开始执行时已经齐了。只有会执行的：参数
   * 不合结构的、没有这个工具的不在里面，出错重新请求时只有新的那次的。同一步的调用拿到的是同一个数组，可以照它认是不是
   * 同一步。只读，改它会抛错。只有回复、合并往事（含合并以后的整理）里有
   */
  stepCalls?: readonly string[];
  /** 回复被中止、等模型输出超时、或这次调用超时时触发。核心不等工具停下，有副作用的工具要响应它 */
  abortSignal: AbortSignal;
  /** 日志，每条自动带上会话 id、回复 id、工具名与 toolCallId。不要记参数与结果里的对话内容 */
  logger: Logger;
  /** 工具声明的环境变量，只含这几个，值都不为空 */
  env: Readonly<Record<ENV, string>>;
  /**
   * 装配方给这个工具的设置值（如洛璃服务给插件声明的设置项，ADR-0023）；核心不认识它们，原样交给工具。
   * 这次回复开始时的那一份；装配方没给时没有
   */
  settings?: Readonly<Record<string, ToolSettingValue>>;
  /** 装配方给这个工具的用量计数（如每天最多几次，ADR-0023）；核心不认识计在哪里。没给时没有 */
  quota?: ToolQuota;
};

/** 工具调用在哪种请求里（见 ToolContext.purpose） */
export type ToolPurpose = 'reply' | 'curate' | 'merge' | 'worker';

/** 装配方给工具的一个设置值 */
export type ToolSettingValue = string | number | boolean;

/**
 * 装配方给工具的用量计数（ADR-0023）：工具在发出要计数的请求之前 take 占一次，占到了返回 true；到了上限返回
 * false，不计数。核心只把它交给工具，不调用
 */
export type ToolQuota = {
  take(): boolean;
  /** 已经占了几次（如今天的） */
  used(): number;
  /** 此刻的上限 */
  limit(): number;
};

/**
 * 以后的回复（和摘要）里怎么呈现这个工具的结果（ADR-0006）：完整、不保留（只留调用和那次的回答）、
 * 截短到 maxChars 字、或自定义的呈现函数（返回能转成 JSON 的值，字符串也行）。
 * 当次回复的循环里模型看到的总是完整结果。结果带图片（TextAndImages）时只对文字部分这样处理，
 * 呈现函数拿到的 output 是文字，图片照样发；不保留时图片一起省略。只在这一次回复交给模型的部分
 * （TextAndImages 的 transient、unsaved）以后整个不出现，不经过这里
 */
export type ToolHistory<INPUT = unknown, OUTPUT = unknown> =
  'full' | 'omit' | { maxChars: number } | ((call: { input: INPUT; output: OUTPUT }) => unknown);

/**
 * defineTool 的结果，清单里列的就是它。各工具的参数类型在这里抹成 unknown：
 * 执行前 SDK 已按 input 校验过参数
 */
export type ToolDefinition = {
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodType;
  readonly env: readonly string[];
  readonly timeoutMs?: number;
  readonly history?: ToolHistory;
  /** 给人看的显示名，见 defineTool。核心只把它带在定义上，不发给模型 */
  readonly title?: string;
  /** 说明随这一次还有哪些工具变时才有，见 defineTool */
  readonly describe?: ToolDescribe;
  /** 给界面看的一句话摘要，见 defineTool。核心只把它带在定义上，不调用 */
  readonly summary?: ToolSummary;
  readonly execute: (input: unknown, ctx: ToolContext) => unknown;
};

/**
 * 照这一次请求里有哪些工具写说明（tools 是它们的名字，含自己），用来不提这一次没有的工具。要快、同样的工具给同样的字：
 * 每次请求都算，说明变了前缀缓存就不命中
 */
export type ToolDescribe = (tools: ReadonlySet<string>) => string;

/**
 * 给界面看的一句话摘要：拿到参数与结果（还没有结果、出错时 output 为 undefined；带图片的结果
 * 只给常驻的文字部分，带着给界面的数据时另给 ui），返回一句话；没有可说的返回 undefined。面板与 CLI 显示工具调用时用它，
 * 没写时显示工具名加参数的前一截。由洛璃服务调用，出错时当作没写
 */
export type ToolSummary<INPUT = unknown, OUTPUT = unknown> = (call: {
  input: INPUT;
  output?: OUTPUT;
  ui?: unknown;
}) => string | undefined;

/**
 * 定义一个工具。通用工具放在插件里（plugins/<名字>/，经 @luoli/plugin-api 引用），插件安装时注册（ADR-0030）；
 * 洛璃服务自己的工具（如任务）由服务装配
 */
export function defineTool<SCHEMA extends z.ZodType, OUTPUT, ENV extends string = never>({
  env = [],
  history,
  summary,
  execute,
  ...rest
}: {
  /** 给模型看的名字：小写字母、数字、下划线，以字母开头，清单里不能重复 */
  name: string;
  /** 给模型看的说明：做什么、什么时候用 */
  description: string;
  /** 说明里提到别的工具时写（可选）：发给模型的用它给的，代替 description，见 ToolDescribe。出错时用 description */
  describe?: ToolDescribe;
  /**
   * 给人看的显示名（可选），如「抓取网页」：面板显示工具调用时用它代替工具名（ADR-0019）。只给人看，
   * 不进发给模型的工具定义，不影响历史的呈现；核心只把它带在定义上，由洛璃服务用（同 summary）。
   * 换行压成空格、去掉首尾空白，是空的当作没写
   */
  title?: string;
  /** 参数结构（zod）。execute 收到的是按它解析过的值 */
  input: SCHEMA;
  /** 需要的环境变量。缺少任何一个（或为空）时不装这个工具 */
  env?: readonly ENV[];
  /** 一次调用的时限（毫秒）；不给时用会话的默认值 */
  timeoutMs?: number;
  /** 以后的回复里怎么呈现结果，见 ToolHistory */
  history?: ToolHistory<z.output<SCHEMA>, HistoryOutput<Awaited<OUTPUT>>>;
  /** 给界面看的一句话摘要（可选），见 ToolSummary。如 fetch：网址加页面标题 */
  summary?: ToolSummary<z.output<SCHEMA>, HistoryOutput<Awaited<OUTPUT>>>;
  /**
   * 执行：返回能转成 JSON 的值（字符串也行），或者带图片的 TextAndImages（可以另带只在这一次回复交给模型的
   * 部分、给界面的数据）；抛错即这次调用失败，模型会看到错误说明
   */
  execute: (input: z.output<SCHEMA>, ctx: ToolContext<ENV>) => OUTPUT;
}): ToolDefinition {
  return {
    ...rest,
    env,
    history:
      typeof history === 'function'
        ? (call) =>
            history(call as { input: z.output<SCHEMA>; output: HistoryOutput<Awaited<OUTPUT>> })
        : history,
    ...(summary
      ? {
          summary: (call) =>
            summary(
              call as {
                input: z.output<SCHEMA>;
                output?: HistoryOutput<Awaited<OUTPUT>>;
                ui?: unknown;
              },
            ),
        }
      : {}),
    execute: (input, ctx) => execute(input as z.output<SCHEMA>, ctx),
  };
}

/** 呈现函数拿到的结果：带图片的结果只给文字部分 */
type HistoryOutput<OUTPUT> = OUTPUT extends TextAndImages ? string : OUTPUT;

/**
 * 装上的一个工具：定义，加上它声明的环境变量的值；装配方另给的设置值、用量计数（可选），执行时原样放进 ctx
 */
export type InstalledTool = {
  readonly definition: ToolDefinition;
  readonly env: Readonly<Record<string, string>>;
  readonly settings?: Readonly<Record<string, ToolSettingValue>>;
  readonly quota?: ToolQuota;
};

/** 装配的结果：装上的工具（按清单顺序），以及缺环境变量没装的（缺哪些） */
export type ToolSetup = {
  tools: InstalledTool[];
  skipped: Array<{ name: string; missing: string[] }>;
};

/** 清单里的工具定义有误（名字不合规、重名等）。信息里列出每个工具与它的问题 */
export class ToolDefinitionError extends Error {
  constructor(readonly problems: Array<{ tool: string; problems: string[] }>) {
    const list = problems.map(
      (entry) => `${entry.tool || '（空）'}（${entry.problems.join('，')}）`,
    );
    super(`工具定义有误：${list.join('；')}`);
    this.name = 'ToolDefinitionError';
  }
}

const toolName = /^[a-z][a-z0-9_]*$/;
// setTimeout 超过 2^31-1 毫秒会被当成 1 毫秒，立刻超时
const maxTimeoutMs = 2 ** 31 - 1;

/**
 * 装配工具清单：先检查全部定义，有误时抛 ToolDefinitionError（前端据此退出）；
 * 再按环境变量决定装哪些。env 由调用方给（核心不读 process.env），空字符串算缺。
 * 每个工具执行时只拿到自己声明的那几个变量
 */
export function installTools(
  definitions: readonly ToolDefinition[],
  env: Readonly<Record<string, string | undefined>>,
): ToolSetup {
  // 按名字归并问题，按清单里第一次出现的顺序列出
  const problems = new Map<string, string[]>();
  const report = (name: string, problem: string) => {
    const list = problems.get(name) ?? [];
    if (!list.includes(problem)) list.push(problem);
    problems.set(name, list);
  };
  const counts = new Map<string, number>();
  for (const { name } of definitions) counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const definition of definitions) {
    const { name, timeoutMs, history, summary, title, describe } = definition;
    if (!toolName.test(name)) report(name, '名字只能用小写字母、数字和下划线，以字母开头');
    if (counts.get(name)! > 1) report(name, '重名');
    if (
      timeoutMs !== undefined &&
      !(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= maxTimeoutMs)
    ) {
      report(name, `timeoutMs 必须是 1 到 ${maxTimeoutMs} 之间的整数（毫秒）`);
    }
    if (history !== undefined && !isHistory(history)) {
      report(name, 'history 只能是 full、omit、{ maxChars: 正整数 } 或函数');
    }
    if (summary !== undefined && typeof summary !== 'function') {
      report(name, 'summary 只能是函数');
    }
    if (describe !== undefined && typeof describe !== 'function') {
      report(name, 'describe 只能是函数');
    }
    if (title !== undefined && typeof title !== 'string') {
      report(name, 'title 只能是字符串');
    }
  }
  if (problems.size > 0) {
    throw new ToolDefinitionError([...problems].map(([tool, list]) => ({ tool, problems: list })));
  }

  const setup: ToolSetup = { tools: [], skipped: [] };
  for (const definition of definitions) {
    const missing = definition.env.filter((name) => !env[name]);
    if (missing.length > 0) {
      setup.skipped.push({ name: definition.name, missing });
      continue;
    }
    setup.tools.push({
      definition,
      env: Object.fromEntries(definition.env.map((name) => [name, env[name]!])),
    });
  }
  return setup;
}

function isHistory(value: unknown): boolean {
  if (value === 'full' || value === 'omit' || typeof value === 'function') return true;
  if (typeof value !== 'object' || value === null || !('maxChars' in value)) return false;
  const { maxChars } = value;
  return typeof maxChars === 'number' && Number.isSafeInteger(maxChars) && maxChars > 0;
}

/**
 * 一次工具调用以错误结束。message 就是交给模型的错误说明，写进历史的 errorText 也是它。
 * SDK 把工具的错误交给模型时取 toString()，这里只返回 message，不带类型名
 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }

  override toString(): string {
    return this.message;
  }
}

/**
 * 模型看到的错误说明，与 SDK 相同（@ai-sdk/provider 的 getErrorMessage）：字符串原样，
 * Error 取 toString()（如 `TypeError: fetch failed`），其他转成 JSON
 */
function modelErrorText(error: unknown): string {
  if (error == null) return 'unknown error';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.toString();
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** 这个工具在有 tools 这些工具的请求里的说明（见 ToolDescribe） */
export function descriptionIn(
  tools: ReadonlySet<string>,
  { description, describe }: ToolDefinition,
): string {
  if (!describe) return description;
  try {
    return describe(tools);
  } catch {
    return description;
  }
}

/**
 * 装上的工具换成 streamText 的工具集。按清单顺序：发给模型的工具定义每次都一样，利于前缀缓存。
 * 发给模型的只有名字、说明、参数结构；显示名（title）、界面摘要只给人看，不在里面。
 * run 执行一次调用（摘要请求不执行工具，给一个不会被调用的 run）。
 * 结果交给模型时，带图片的结果从 files 读出图片，以文字加图片的内容部件交给模型；只在这一次回复的图片
 * 从 transient 取（这次回复里 run 记进去的）。其余照旧
 */
export function toToolSet(
  tools: readonly InstalledTool[],
  run: (
    tool: InstalledTool,
    input: unknown,
    options: ToolExecutionOptions<unknown>,
  ) => Promise<unknown>,
  files: FileStore,
  transient?: TransientImages,
): ToolSet {
  const toModelOutput = toolModelOutput(files, transient);
  const names = new Set(tools.map(({ definition }) => definition.name));
  return Object.fromEntries(
    tools.map((installed) => [
      installed.definition.name,
      {
        description: descriptionIn(names, installed.definition),
        inputSchema: installed.definition.input,
        execute: (input: unknown, options: ToolExecutionOptions<unknown>) =>
          run(installed, input, options),
        toModelOutput,
      },
    ]),
  );
}

/** 一次工具调用结束时交给调用方写进工具调用表的一行（回复 id 由调用方补上） */
export type RecordToolCall = (call: Omit<ToolCall, 'replyId'>) => Promise<void>;

/** 往工具调用表写行的函数（回复 id 是 replyId）。写入出错只记一行 tool_call.record_failed，不影响工具调用 */
export function toolCallRecorder({
  store,
  replyId,
  logger,
  logFields,
}: {
  store: Pick<ConversationStore, 'recordToolCall'>;
  replyId: string;
  logger: Logger;
  logFields: object;
}): RecordToolCall {
  return async (row) => {
    try {
      await store.recordToolCall({ replyId, ...row });
    } catch (error) {
      logger.error(
        { ...logFields, tool: row.tool, error: summarizeError(error) },
        'tool_call.record_failed',
      );
    }
  };
}

/**
 * 执行一次工具调用：限时，结束时记一条 tool.end，并用同一份数据在工具调用表写一行
 * （都不记参数与结果的内容）。
 * 时限到或回复被中止时立即结束这次调用，不等工具停下（它的 ctx.abortSignal 已触发）。
 * 出错都换成 ToolError：工具抛的错照 SDK 的写法转成文字，超时是「工具执行超时（N 秒）」。
 * 结果带图片（TextAndImages）时，图片存进 files，返回只含地址的结果（见 StoredToolContent）；只在这一次
 * 回复的图片、不存的文字不存，按 toolCallId 记进 transient；给界面的数据转不了 JSON 时按失败处理。
 * 结果长度只算常驻的文字，tool.end 另记常驻的图片张数，有只在这一次回复的图片时另记它的张数
 */
export async function runTool(
  { definition, env, settings, quota }: InstalledTool,
  input: unknown,
  {
    toolCallId,
    abortSignal,
    timeoutMs,
    step,
    conversation,
    replyId,
    triggers,
    eventTriggered,
    removedTools,
    reportUsage,
    stepCalls,
    logger,
    logFields,
    record,
    files,
    transient,
    purpose,
    workerId,
  }: {
    toolCallId: string;
    /** SDK 交给这次调用的中止信号：回复被中止、等模型输出超时 */
    abortSignal?: AbortSignal;
    /** 默认时限（毫秒）；工具自己声明了 timeoutMs 时用它的 */
    timeoutMs: number;
    /** 第几步（从 1 数） */
    step: number;
    conversation: ToolContext['conversation'];
    replyId: ToolContext['replyId'];
    triggers: ToolContext['triggers'];
    eventTriggered?: ToolContext['eventTriggered'];
    removedTools?: ToolContext['removedTools'];
    reportUsage?: ToolContext['reportUsage'];
    stepCalls?: ToolContext['stepCalls'];
    logger: Logger;
    logFields: object;
    /** 写工具调用表；出错由它自己处理，不抛出 */
    record: RecordToolCall;
    /** 结果里的图片存在这里 */
    files: FileStore;
    /** 这次回复里只在这一次回复交给模型的图片的数据、不存的文字记在这里 */
    transient: TransientImages;
    /** 在哪种请求里（见 ToolPurpose），原样放进 ctx */
    purpose: ToolPurpose;
    /** worker 自己的 id（见 ToolContext.workerId），原样放进 ctx */
    workerId?: ToolContext['workerId'];
  },
): Promise<unknown> {
  const fields = { ...logFields, tool: definition.name, toolCallId };
  const limitMs = definition.timeoutMs ?? timeoutMs;
  const startedAt = Date.now();
  const end = async (
    level: 'info' | 'warn',
    outcome: ToolCall['outcome'],
    {
      errorType,
      resultLength,
      images,
      transientImages,
    }: {
      errorType?: string;
      resultLength?: number;
      images?: number;
      transientImages?: number;
    } = {},
  ) => {
    const durationMs = Date.now() - startedAt;
    const details = {
      ...(errorType === undefined ? {} : { errorType }),
      ...(resultLength === undefined ? {} : { resultLength }),
      ...(images === undefined ? {} : { images }),
      ...(transientImages === undefined ? {} : { transientImages }),
    };
    logger[level]({ ...fields, step, durationMs, outcome, ...details }, 'tool.end');
    await record({
      toolCallId,
      tool: definition.name,
      step,
      startedAt: new Date(startedAt).toISOString(),
      durationMs,
      outcome,
      ...(errorType === undefined ? {} : { error: errorType }),
      ...(resultLength === undefined ? {} : { outputChars: resultLength }),
    });
  };

  const limit = new AbortController();
  // 怎么结束的：时限到、回复被中止；按它记结果，不看是哪个 promise 先落定
  let ended: 'timeout' | 'aborted' | undefined;
  let timer: NodeJS.Timeout | undefined;
  let onAbort = () => {};
  const stopped = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ended ??= 'timeout';
      limit.abort(new DOMException(`工具执行超时（${limitMs / 1000} 秒）`, 'TimeoutError'));
      reject(limit.signal.reason);
    }, limitMs);
    onAbort = () => {
      ended ??= 'aborted';
      reject(abortSignal?.reason);
    };
    if (abortSignal?.aborted) onAbort();
    else abortSignal?.addEventListener('abort', onAbort, { once: true });
  });
  const ctx: ToolContext = {
    conversation,
    replyId,
    toolCallId,
    purpose,
    ...(workerId === undefined ? {} : { workerId }),
    triggers,
    ...(eventTriggered ? { eventTriggered } : {}),
    ...(removedTools ? { removedTools } : {}),
    ...(reportUsage ? { reportUsage } : {}),
    ...(stepCalls ? { stepCalls } : {}),
    abortSignal: abortSignal ? AbortSignal.any([abortSignal, limit.signal]) : limit.signal,
    logger: withFields(logger, fields),
    env,
    ...(settings ? { settings } : {}),
    ...(quota ? { quota } : {}),
  };
  const running = Promise.resolve().then(() => definition.execute(input, ctx));
  // 时限到、被中止之后没人再等它们；工具晚些抛的错不算未处理的 rejection
  running.catch(() => {});
  stopped.catch(() => {});

  let output: unknown;
  try {
    output = await Promise.race([running, stopped]);
  } catch (error) {
    if (ended === 'timeout') {
      await end('warn', 'timeout');
      throw new ToolError(`工具执行超时（${limitMs / 1000} 秒）`);
    }
    if (ended === 'aborted' || abortSignal?.aborted) {
      await end('info', 'aborted');
      throw new ToolError('工具调用被中止');
    }
    await end('warn', 'failed', { errorType: errorKind(error) });
    throw new ToolError(modelErrorText(error));
  } finally {
    clearTimeout(timer);
    abortSignal?.removeEventListener('abort', onAbort);
  }

  // 带图片的结果：图片存进文件存储，结果里只留地址。存不了的图片换成说明，调用照常完成。
  // 只在这一次回复的图片不存，数据记进 transient，交给模型时取出
  if (output instanceof TextAndImages) {
    let result: Awaited<ReturnType<typeof storeToolContent>>;
    try {
      result = await storeToolContent(output, files, {
        onUnsaved: (mediaType, error) =>
          logger.warn(
            { ...fields, step, mediaType, errorType: errorKind(error) },
            'tool.image_unsaved',
          ),
        onInvalid: (mediaType) =>
          logger.warn({ ...fields, step, mediaType }, 'tool.transient_image_invalid'),
      });
    } catch (error) {
      // 给界面的数据转不了 JSON（这时什么都还没存）
      await end('warn', 'failed', { errorType: errorKind(error) });
      throw new ToolError(`工具的结果无法转成 JSON：${modelErrorText(error)}`);
    }
    const { stored, transientImages } = result;
    if (transientImages.length > 0) transient.put(toolCallId, transientImages);
    if (output.unsaved !== undefined) transient.putText(toolCallId, output.unsaved);
    await end('info', 'completed', {
      resultLength: toolContentText(stored).length,
      images: toolContentImages(stored).length,
      ...(transientImages.length > 0 ? { transientImages: transientImages.length } : {}),
    });
    return stored;
  }

  // 交给模型的文字：字符串原样，其他转成 JSON（undefined 是 null）。转不了按失败处理，
  // 免得之后整次回复出错。结果长度记的是这段文字的字符数
  let text: string;
  try {
    text = typeof output === 'string' ? output : (JSON.stringify(output) ?? 'null');
  } catch (error) {
    await end('warn', 'failed', { errorType: errorKind(error) });
    throw new ToolError(`工具的结果无法转成 JSON：${modelErrorText(error)}`);
  }
  await end('info', 'completed', { resultLength: text.length });
  return output;
}

/** 每条日志都带上 fields；同名时以 fields 为准 */
function withFields(logger: Logger, fields: object): Logger {
  return {
    info: (own, msg) => logger.info({ ...own, ...fields }, msg),
    warn: (own, msg) => logger.warn({ ...own, ...fields }, msg),
    error: (own, msg) => logger.error({ ...own, ...fields }, msg),
  };
}

type Part = TextStreamPart<ToolSet>;

/**
 * 包在一次回复的 streamText 流上（转成 UI 流之前）：数工具调用；参数不合结构、调了不存在的工具的
 * 调用（SDK 不执行，直接以错误交给模型）记一条 tool.end，在工具调用表写一行；工具的错误都换成
 * ToolError，转 UI 流时据此与回复失败区分，写进历史的 errorText 与模型看到的相同。stepsBefore 是这次
 * streamText 之前已经走过几步（一个 worker 可能要几次 streamText，步数接着数）
 */
export function watchToolCalls({
  logger,
  logFields,
  record,
  stepsBefore = 0,
}: {
  logger: Logger;
  logFields: object;
  record: RecordToolCall;
  stepsBefore?: number;
}): {
  stream: TransformStream<Part, Part>;
  /** 到目前为止的工具调用次数，含不合规的 */
  count: () => number;
} {
  let calls = 0;
  // 第几步（从 1 数），按流里的 start-step 数
  let step = stepsBefore;
  const stream = new TransformStream<Part, Part>({
    async transform(part, controller) {
      if (part.type === 'start-step') step++;
      if (part.type === 'tool-call') {
        calls++;
        if (part.invalid) {
          const errorType = errorKind(part.error);
          logger.warn(
            {
              ...logFields,
              tool: part.toolName,
              toolCallId: part.toolCallId,
              step,
              // SDK 不执行，没有耗时
              durationMs: 0,
              outcome: 'failed',
              errorType,
            },
            'tool.end',
          );
          await record({
            toolCallId: part.toolCallId,
            tool: part.toolName,
            step,
            startedAt: new Date().toISOString(),
            durationMs: 0,
            outcome: 'failed',
            error: errorType,
          });
          controller.enqueue({ ...part, error: new ToolError(modelErrorText(part.error)) });
          return;
        }
      }
      // 不合规的调用随后还有一个 tool-error，SDK 已把错误转成文字；执行出错的已是 ToolError
      if (
        part.type === 'tool-error' &&
        !part.providerExecuted &&
        !(part.error instanceof ToolError)
      ) {
        controller.enqueue({ ...part, error: new ToolError(modelErrorText(part.error)) });
        return;
      }
      controller.enqueue(part);
    },
  });
  return { stream, count: () => calls };
}
