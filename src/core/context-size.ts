import { asSchema, isToolUIPart } from 'ai';
import type { Message } from './message.js';
import { isStoredToolContent, toolContentText, toolContentTransientText } from './tool-content.js';
import { descriptionIn, type InstalledTool, type ToolDefinition } from './tools.js';

/*
 * 手动压缩、清空时估算上下文变成多大（核心算数，前端只管画）：之前的大小是服务端报的输入 token，
 * 之后的大小按字数比例估算，即「之后 = 之前的 token × 之后的字数 ÷ 之前的字数」。两边的字数用同一种数法
 * （requestChars）：只数正文，不数 role、type 这些键和外面的括号（结构的字远比成段的正文便宜，数进去的话
 * 历史多的「之前」显得太长）。图片、文件不算字数，所以带图片的请求算出来的「之后」会偏大一点
 */

/** 发给模型的一个工具定义：名字、说明、参数的 JSON Schema（和 SDK 发出去的是同样的几项） */
export type ToolSpec = { name: string; description: string; inputSchema: unknown };

/**
 * 一次请求的正文有多少字（UTF-16 码元）：system 的文字；history 里每条消息的正文（见 messageChars）；
 * 请求末尾那几段（记忆）的文字；每个工具定义的名字、说明，和参数的 JSON Schema 的 JSON
 */
export function requestChars({
  system,
  history,
  tail,
  tools,
}: {
  system: string;
  history: readonly Message[];
  tail: readonly string[];
  tools: readonly ToolSpec[];
}): number {
  return (
    system.length +
    sum(history.map(messageChars)) +
    sum(tail.map((text) => text.length)) +
    sum(tools.map(toolSpecChars))
  );
}

/** 一个工具定义有多少字：名字、说明，和参数的 JSON Schema 的 JSON */
export function toolSpecChars(tool: ToolSpec): number {
  return (
    tool.name.length + tool.description.length + (JSON.stringify(tool.inputSchema) ?? '').length
  );
}

/**
 * 一条消息的正文有多少字：文字、思考的文字；工具调用的参数（参数本身的 JSON）；工具的结果（文字原样，
 * 别的是值的 JSON，带图片的结果只数里面的文字）和出错的说明。图片、文件和别的部件不算。
 * 带图片的结果里只在这一次回复交给模型的文字也数：没经过呈现的工具结果（那次回复自己前几步的）在那次回复
 * 后面几步的请求里带着它；经过呈现的（以后的回复里的历史）已经没有这一部分，数出来是 0。给界面的数据不数
 */
export function messageChars(message: Message): number {
  const { dialogue, toolCalls } = messageCharsByKind(message);
  return dialogue + toolCalls;
}

/**
 * 一条消息的正文分成两份（数法同 messageChars，两份之和就是它）：dialogue 是文字、思考的文字；toolCalls 是
 * 工具调用的参数、结果和出错的说明。/usage 按它分「对话」「工具调用」（ADR-0026）
 */
export function messageCharsByKind(message: Message): { dialogue: number; toolCalls: number } {
  let dialogue = 0;
  let toolCalls = 0;
  for (const part of message.parts) {
    if (part.type === 'text' || part.type === 'reasoning') {
      dialogue += part.text.length;
      continue;
    }
    if (!isToolUIPart(part)) continue;
    toolCalls += part.input === undefined ? 0 : jsonChars(part.input);
    if (part.state === 'output-available') toolCalls += outputChars(part.output);
    else if (part.state === 'output-error') toolCalls += part.errorText.length;
  }
  return { dialogue, toolCalls };
}

/**
 * 工具的结果：字符串原样，带图片的结果（StoredToolContent）只数文字（常驻的和只在这一次回复的），
 * 别的数值的 JSON
 */
function outputChars(output: unknown): number {
  if (typeof output === 'string') return output.length;
  if (isStoredToolContent(output)) {
    return toolContentText(output).length + toolContentTransientText(output).length;
  }
  return jsonChars(output);
}

function jsonChars(value: unknown): number {
  return (JSON.stringify(value) ?? '').length;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * 按字数比例估算之后的 token：四舍五入（之前的 token × 之后的字数 ÷ 之前的字数）。
 * 之前的字数不大于 0 时算不出，为 undefined
 */
export function estimateTokens({
  beforeTokens,
  beforeChars,
  afterChars,
}: {
  beforeTokens: number;
  beforeChars: number;
  afterChars: number;
}): number | undefined {
  if (!(beforeChars > 0)) return undefined;
  return Math.round((beforeTokens * afterChars) / beforeChars);
}

// 工具定义不变，参数的 JSON Schema 每个工具只算一次；说明可能随这一次有哪些工具变，不存
const schemas = new WeakMap<ToolDefinition, Promise<ToolSpec['inputSchema']>>();

/** 装上的工具发给模型的定义（名字、说明、参数的 JSON Schema），次序不变 */
export function toolSpecs(tools: readonly InstalledTool[]): Promise<ToolSpec[]> {
  const names = new Set(tools.map(({ definition }) => definition.name));
  return Promise.all(
    tools.map(async ({ definition }) => {
      let schema = schemas.get(definition);
      if (!schema) {
        schema = (async () => asSchema(definition.input).jsonSchema)();
        // 算错了不留着：下次再算一次
        schema.catch(() => schemas.delete(definition));
        schemas.set(definition, schema);
      }
      return {
        name: definition.name,
        description: descriptionIn(names, definition),
        inputSchema: await schema,
      };
    }),
  );
}

/**
 * 现在的上下文占了多少（Conversation.contextUsage，Telegram 的 /usage 用，ADR-0026）。两种：
 * - estimated：当前段里有带 contextTokens 的助手消息（最近的那一条叫「那次回复」）。比例是那次回复的
 *   contextTokens ÷ 那次回复最后一步的请求的字数（数法同压缩前的字数），下一次回复的前缀里每一部分的字数乘它、
 *   四舍五入成 token；
 * - no-reply：当前段里还没有这样的回复（刚压缩、清空、空闲切段以后），不估算。
 */
export type ContextUsage = ContextUsageEstimated | ContextUsageNoReply;

/**
 * 下一次回复的前缀里各部分的 token（估算）。没有的部分没有这一项：
 * - persona：人设；
 * - builtin：内置说明（system 里除人设、会话摘要以外的几节：格式说明、回复的排版、会话标题、清空后的那一句），
 *   加上记忆的开关关着、有记忆时请求末尾那段「记忆功能已关闭」的说明；
 * - summary：会话摘要（「之前的对话摘要」那一节）；
 * - tools：工具定义（此刻的工具清单，去掉这次不给的）；
 * - memory：请求末尾的记忆那一块（开关开着、有记忆时）；
 * - dialogue：当前段每条消息里工具调用以外的正文（人说的话、事件、她的回复和思考，照送模型时的样子）；
 * - toolCalls：工具调用的参数、结果（照历史的规矩呈现）和出错的说明
 */
export type ContextParts = Partial<
  Record<'persona' | 'builtin' | 'summary' | 'tools' | 'memory' | 'dialogue' | 'toolCalls', number>
>;

export type ContextUsageEstimated = {
  kind: 'estimated';
  parts: ContextParts;
  /** 各部分之和 */
  total: number;
  /** 此刻的压缩阈值（compressTokens）；取不到设置时没有 */
  threshold?: number;
  /** 这个会话有几条记忆；记忆的开关关着时没有 */
  memories?: number;
  /** 当前段有几条消息（人说的、事件、她的回复都算，移出了上下文的不算；下面几项同样） */
  messages: number;
  /** 当前段的消息里有几次工具调用 */
  toolCalls: number;
  /** 那次回复的时间（ISO） */
  repliedAt: string;
  /** 那次回复之后写进历史的消息条数（人说的、事件；不算助手消息） */
  newMessages: number;
  /** 当前段最后一条消息的时间（ISO）。空闲从它算起，移出了上下文的也算 */
  lastMessageAt?: string;
  /** 此刻的空闲切段时长（毫秒） */
  idleMs: number;
};

export type ContextUsageNoReply = {
  kind: 'no-reply';
  /** 同 estimated */
  memories?: number;
  /** 当前段里的消息条数（人说的、事件；不算助手消息），即「新增消息」 */
  newMessages: number;
  /** 当前段最后一条消息的时间（ISO）；没有消息时没有 */
  lastMessageAt?: string;
  idleMs: number;
};
