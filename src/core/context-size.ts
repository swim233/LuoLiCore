import { asSchema, isToolUIPart } from 'ai';
import type { Message } from './message.js';
import { isStoredToolContent, toolContentText, toolContentTransientText } from './tool-content.js';
import type { InstalledTool, ToolDefinition } from './tools.js';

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
    sum(
      tools.map(
        (tool) =>
          tool.name.length +
          tool.description.length +
          (JSON.stringify(tool.inputSchema) ?? '').length,
      ),
    )
  );
}

/**
 * 一条消息的正文有多少字：文字、思考的文字；工具调用的参数（参数本身的 JSON）；工具的结果（文字原样，
 * 别的是值的 JSON，带图片的结果只数里面的文字）和出错的说明。图片、文件和别的部件不算。
 * 带图片的结果里只在这一次回复交给模型的文字也数：没经过呈现的工具结果（那次回复自己前几步的）在那次回复
 * 后面几步的请求里带着它；经过呈现的（以后的回复里的历史）已经没有这一部分，数出来是 0。给界面的数据不数
 */
export function messageChars(message: Message): number {
  return sum(
    message.parts.map((part) => {
      if (part.type === 'text' || part.type === 'reasoning') return part.text.length;
      if (!isToolUIPart(part)) return 0;
      const input = part.input === undefined ? 0 : jsonChars(part.input);
      if (part.state === 'output-available') return input + outputChars(part.output);
      if (part.state === 'output-error') return input + part.errorText.length;
      return input;
    }),
  );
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

// 工具定义不变，参数的 JSON Schema 每个工具只算一次
const specs = new WeakMap<ToolDefinition, Promise<ToolSpec>>();

/** 装上的工具发给模型的定义（名字、说明、参数的 JSON Schema），次序不变 */
export function toolSpecs(tools: readonly InstalledTool[]): Promise<ToolSpec[]> {
  return Promise.all(
    tools.map(({ definition }) => {
      let spec = specs.get(definition);
      if (!spec) {
        spec = (async () => ({
          name: definition.name,
          description: definition.description,
          inputSchema: await asSchema(definition.input).jsonSchema,
        }))();
        // 算错了不留着：下次再算一次
        spec.catch(() => specs.delete(definition));
        specs.set(definition, spec);
      }
      return spec;
    }),
  );
}
