import type { LanguageModel } from 'ai';
import { askOnce } from './ask-once.js';
import { summarizeError } from './errors.js';
import { silentLogger, type Logger } from './logger.js';
import { recordModelCall } from './model-call.js';
import type { PromptSource } from './prompt-files.js';
import type { ConversationStore } from './storage/types.js';

// 标题：给一段对话，让模型概括成一个短标题，给人看。这里只管拼请求、调模型、整理输出、记账；标题存在哪里、什么时候
// 生成、没生成出来显示什么，都由调用方定。
//
// 另开的一次模型调用：instructions 是 prompts/title.md，消息里只有一条 user 消息，是这段对话。不带人设、历史、记忆、工具、
// 发言人的名字，不带会话请求头（模型对象自带的附加请求头照常）。关掉思考，被拒收时去掉这个参数再发一次（见 ask-once.ts）。

/**
 * 几个定死的数：整次的时限（毫秒）、最多输出多少 token（去掉关思考的参数重发时，思考也占）、每条对话最多取几个字、标题
 * 最多几个字（提示词要求 12 字以内，写超一点的照收；超过这个数说明它没在写标题，如回答起了对话里的问题，截断了也没有
 * 意义）。字都按码点数
 */
const titleDefaults = {
  timeoutMs: 30_000,
  maxOutputTokens: 1000,
  maxMessageChars: 1000,
  maxTitleChars: 40,
} as const;

/** 没有主题时模型写的（见 prompts/title.md） */
const noTopic = '无';

/** 对话里的一条：谁说的、说了什么 */
export type TitleMessage = { role: 'user' | 'assistant'; text: string };

/** 生成标题用的设置：开始时取一份，这一次从头到尾用它 */
export type TitleSettings = {
  /** 回复所用的模型对象（带着附加请求头） */
  model: Exclude<LanguageModel, string>;
  /** 重试次数，同回复 */
  maxRetries: number;
};

/**
 * 一次生成怎么结束的：
 * - titled：title 是整理过的标题；
 * - no-topic：对话还没有具体的主题（如只打了招呼），或者一条都没有；
 * - failed：出错、超时、提示词有误，或者模型的输出不是标题（空的、太长）；
 * - aborted：被调用方中止
 */
export type TitleResult =
  { outcome: 'titled'; title: string } | { outcome: 'no-topic' | 'failed' | 'aborted' };

/**
 * 给一段对话生成标题，见文件开头。对话一条都没有时不发请求。提示词读不了、有误时也没有发请求，不记模型调用，记一行
 * title.prompt_failed。日志 title.start、title.end 带会话 id、模型、用时、请求次数、用量、结果，不记对话和标题的内容。
 * 从不抛错
 */
export async function generateTitle({
  conversationId,
  store,
  messages,
  prompts,
  settings: { model, maxRetries },
  logger = silentLogger,
  abortSignal,
  timeoutMs = titleDefaults.timeoutMs,
}: {
  /** 记在哪个会话下：模型调用表、请求记录、日志 */
  conversationId: string;
  store: Pick<ConversationStore, 'recordCall'>;
  /** 要概括的对话，按先后 */
  messages: readonly TitleMessage[];
  /** 开始时读一次 */
  prompts: PromptSource;
  settings: TitleSettings;
  logger?: Logger;
  abortSignal?: AbortSignal;
  /** 整次的时限，默认 30 秒 */
  timeoutMs?: number;
}): Promise<TitleResult> {
  if (messages.length === 0) return { outcome: 'no-topic' };
  const logFields = { conversationId, modelId: model.modelId };
  let instructions: string;
  try {
    instructions = (await prompts.load()).title;
  } catch (error) {
    logger.warn({ ...logFields, error: summarizeError(error) }, 'title.prompt_failed');
    return { outcome: 'failed' };
  }
  if (abortSignal?.aborted) return { outcome: 'aborted' };

  logger.info(logFields, 'title.start');
  const asked = await askOnce({
    purpose: 'title',
    conversationId,
    model,
    maxRetries,
    instructions,
    messages: [{ role: 'user', content: dialogueText(messages) }],
    maxOutputTokens: titleDefaults.maxOutputTokens,
    timeoutMs,
    abortSignal,
    logger,
    logFields,
  });
  const { answer } = asked;
  const title = answer.type === 'text' ? tidyTitle(answer.text) : '';
  const tooLong = [...title].length > titleDefaults.maxTitleChars;
  const usable = title !== '' && !tooLong;

  let result: TitleResult;
  if (answer.type === 'aborted') result = { outcome: 'aborted' };
  else if (!usable) result = { outcome: 'failed' };
  else if (title === noTopic) result = { outcome: 'no-topic' };
  else result = { outcome: 'titled', title };

  // 模型答了、但答的不是标题的，在模型调用表里算 empty，和出错的分开
  const answered = usable ? 'completed' : 'empty';
  await recordModelCall(
    store,
    {
      kind: { purpose: 'title' },
      ...asked.call,
      outcome: answer.type === 'text' ? answered : answer.type === 'aborted' ? 'aborted' : 'failed',
    },
    { logger, logFields: { conversationId, purpose: 'title' } },
  );
  logger[result.outcome === 'failed' ? 'warn' : 'info'](
    {
      ...logFields,
      ...asked.logFields,
      outcome: result.outcome,
      ...(tooLong ? { tooLong } : {}),
      ...(answer.type === 'text' && title === '' ? { empty: true } : {}),
    },
    'title.end',
  );
  return result;
}

/** 请求里的对话：每条写明是谁说的，之间空一行；太长的截断，末尾加「…」 */
function dialogueText(messages: readonly TitleMessage[]): string {
  return messages
    .map(({ role, text }) => {
      const chars = [...text];
      const max = titleDefaults.maxMessageChars;
      const shown = chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
      return `${role === 'user' ? '用户' : '助手'}：${shown}`;
    })
    .join('\n\n');
}

/** 能包住整个标题的引号 */
const quotes = ['「」', '『』', '《》', '“”', '""', "''"];

/**
 * 整理模型的输出：取第一个不是空白的行，连续的空白合成一个空格，去掉包着整个标题的一对引号和末尾的句号（句号在引号里面、
 * 外面都算）
 */
function tidyTitle(output: string): string {
  const line = output.split('\n').find((item) => item.trim() !== '') ?? '';
  const text = withoutPeriod(line.trim().replace(/\s+/g, ' '));
  const inner = text.slice(1, -1);
  // 里面还有同样的引号，说明首尾两个不是一对（如「《甲》和《乙》」这样两头都是书名的）
  const wrapped = quotes.some(
    ([open, close]) =>
      text.length > 1 &&
      text.startsWith(open!) &&
      text.endsWith(close!) &&
      !inner.includes(open!) &&
      !inner.includes(close!),
  );
  return wrapped ? withoutPeriod(inner.trim()) : text;
}

const withoutPeriod = (text: string) => text.replace(/[\s。.]+$/, '');
