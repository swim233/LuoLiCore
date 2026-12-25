import type { LanguageModelMiddleware } from 'ai';
import { toolSpecChars } from './context-size.js';

// 一次请求大约多少 token，换来源时和各家的上下文上限比（见 sources.ts）。有模型服务报过的实际大小才知道：
// - 第一次请求由调用方给（见 conversation.ts）：这次要发的字数 × 一个字大约多少 token，后者取这一段最近一次回复的；
// - 同一次调用里后面的步：上一步的实际输入加输出，再加上之后新添的内容。新添的按字数估，上一步的实际输入 ÷ 它的字数是一个字
//   大约多少 token。
// 图片、文件不算字数

type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type CallParams = Parameters<WrapStream>[0]['params'];
type PromptMessage = CallParams['prompt'][number];

/** 一次请求大约多大：一共多少 token，一个字大约多少 token */
export type RequestSize = { tokens: number; perChar: number };

/** 一次请求报的实际用量 */
type Reported = { input: number | undefined; output: number | undefined };

/** 发给模型的一条消息的正文有多少字，数法同 messageChars */
function promptChars({ content }: PromptMessage): number {
  if (typeof content === 'string') return content.length;
  let chars = 0;
  for (const part of content) {
    if (part.type === 'text' || part.type === 'reasoning') chars += part.text.length;
    else if (part.type === 'tool-call') chars += jsonChars(part.input);
    else if (part.type === 'tool-result') chars += outputChars(part.output);
  }
  return chars;
}

function outputChars(
  output: Extract<
    Extract<PromptMessage, { role: 'tool' }>['content'][number],
    { type: 'tool-result' }
  >['output'],
): number {
  switch (output.type) {
    case 'text':
    case 'error-text':
      return output.value.length;
    case 'json':
    case 'error-json':
      return jsonChars(output.value);
    case 'content':
      return sum(output.value.map((part) => (part.type === 'text' ? part.text.length : 0)));
    default:
      return 0;
  }
}

const jsonChars = (value: unknown): number => (JSON.stringify(value) ?? '').length;
const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

export type RequestMeter = ReturnType<typeof createRequestMeter>;

/** 一次模型调用一个：每一步前估这一次请求多大，每一步走完记下实际的。这次调用里的请求是一直往后加的 */
export function createRequestMeter() {
  // 第一次请求多大，由调用方给；还不知道它有几条消息
  let first: RequestSize | undefined;
  // 知道大小的最近一次请求：它有几条消息，它的输出多少 token（没报、大小是调用方给的时候没有）
  let known: (RequestSize & { messages: number; output?: number }) | undefined;
  return {
    /** 下一次请求的大小，知道时给 */
    begin(size: RequestSize | undefined): void {
      if (size) first = size;
    },

    /** 要发的这一次请求大约多少 token；不知道时为 undefined */
    estimate(prompt: readonly PromptMessage[]): number | undefined {
      if (first) known = { ...first, messages: prompt.length };
      first = undefined;
      if (!known) return undefined;
      const { tokens, perChar, messages, output } = known;
      const [next, ...rest] = prompt.slice(messages);
      if (!next) return tokens;
      // 紧跟着的助手消息就是那一次的输出
      const said =
        next.role === 'assistant' && output !== undefined ? output : promptChars(next) * perChar;
      return tokens + said + sum(rest.map(promptChars)) * perChar;
    },

    /** 一次请求正常走完，报了实际用量。没报输入的不算 */
    measured({ prompt, tools = [] }: CallParams, { input, output }: Reported): void {
      if (input === undefined) return;
      const specs = tools.map((tool) =>
        tool.type === 'function'
          ? toolSpecChars({ ...tool, description: tool.description ?? '' })
          : 0,
      );
      const chars = sum(prompt.map(promptChars)) + sum(specs);
      known = {
        tokens: input,
        perChar: chars > 0 ? input / chars : 0,
        messages: prompt.length,
        ...(output === undefined ? {} : { output }),
      };
    },
  };
}
