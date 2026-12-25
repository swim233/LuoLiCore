import { askOnce } from './ask-once.js';
import { summarizeError } from './errors.js';
import { silentLogger, type Logger } from './logger.js';
import { recordModelCall } from './model-call.js';
import { fill, type PromptSource } from './prompt-files.js';
import { firstModelId, sourcesOf, type ModelChoice } from './sources.js';
import type { ConversationStore } from './storage/types.js';

// 概括：给一段文字和字数上限，让模型还一句概括，给人看。它不管这段文字是什么（对话、任务内容、worker 的结论）：谁要用谁把
// 文字准备好；概括存在哪里、什么时候生成、没生成出来显示什么，也都由调用方定。
//
// 另开的一次模型调用：instructions 是 prompts/gist.md，消息里只有一条 user 消息，是这段文字。不带人设、历史、记忆、工具，
// 不带会话请求头（模型对象自带的附加请求头照常）。关掉思考，被拒收时去掉这个参数再发一次（见 ask-once.ts）。
//
// 用途（模型调用表、请求记录）和日志的消息名都叫 title，是只有会话标题的时候定的，没有改：标题、摘要合成一类

/** 几个定死的数：每家来源的时限（毫秒）、最多输出多少 token（去掉关思考的参数重发时，思考也占） */
const gistDefaults = { timeoutMs: 30_000, maxOutputTokens: 1000 } as const;

/**
 * 最多收多长（见 lengthOf）。提示词里写的是大约，写超的照收；超过上限的三倍（上限很小时放宽到 40）说明它没在概括，如回答
 * 起了里面的问题，截断了也没有意义
 */
const maxLengthFor = (limit: number) => Math.max(40, limit * 3);

/** 有多长：ASCII 的字母、数字、标点和空格按半个字算，别的一个码点算一个。都算一个的话，写全长英文名的标题收不下 */
const lengthOf = (text: string) =>
  [...text].reduce((length, char) => length + (/[ -~]/.test(char) ? 0.5 : 1), 0);

/** 没有主题时模型写的（见 prompts/gist.md） */
const noTopic = '无';

/** 概括用的设置：开始时取一份，这一次从头到尾用它 */
export type GistSettings = Pick<ModelChoice, 'model' | 'sources'> & {
  /** 重试次数，同回复 */
  maxRetries: number;
};

/**
 * 一次概括怎么结束的：
 * - titled：text 是整理过的概括；
 * - no-topic：文字里还没有具体的主题（如只打了招呼），或者是空的；
 * - failed：出错、超时、提示词有误，或者模型的输出不是概括（空的、太长）；
 * - aborted：被调用方中止
 */
export type GistResult =
  { outcome: 'titled'; text: string } | { outcome: 'no-topic' | 'failed' | 'aborted' };

/**
 * 概括一段文字，见文件开头。文字是空的时不发请求。提示词读不了、有误时也没有发请求，不记模型调用，记一行
 * title.prompt_failed。日志 title.start、title.end 带会话 id、模型、用时、请求次数、用量、结果，不记文字和概括的内容。
 * 从不抛错
 */
export async function generateGist({
  conversationId,
  store,
  text,
  limit,
  prompts,
  settings,
  logger = silentLogger,
  logFields: subject = {},
  abortSignal,
  timeoutMs = gistDefaults.timeoutMs,
}: {
  /** 记在哪个会话下：模型调用表、请求记录、日志 */
  conversationId: string;
  store: Pick<ConversationStore, 'recordCall'>;
  /** 要概括的文字，照原样发 */
  text: string;
  /** 大约多少个字以内，填进提示词 */
  limit: number;
  /** 开始时读一次 */
  prompts: PromptSource;
  settings: GistSettings;
  logger?: Logger;
  /** 日志里另带的几项：概括的是什么（如任务的 id），不带内容 */
  logFields?: object;
  abortSignal?: AbortSignal | undefined;
  /** 每家来源的时限，默认 30 秒 */
  timeoutMs?: number;
}): Promise<GistResult> {
  if (text.trim() === '') return { outcome: 'no-topic' };
  const logFields = { conversationId, ...subject, modelId: firstModelId(settings) };
  let instructions: string;
  try {
    instructions = fill((await prompts.load()).gist, { limit: String(limit) });
  } catch (error) {
    logger.warn({ ...logFields, error: summarizeError(error) }, 'title.prompt_failed');
    return { outcome: 'failed' };
  }
  if (abortSignal?.aborted) return { outcome: 'aborted' };

  logger.info(logFields, 'title.start');
  const asked = await askOnce({
    purpose: 'title',
    conversationId,
    list: sourcesOf(settings),
    maxRetries: settings.maxRetries,
    instructions,
    messages: [{ role: 'user', content: text }],
    maxOutputTokens: gistDefaults.maxOutputTokens,
    timeoutMs,
    abortSignal,
    logger,
    logFields,
  });
  const { answer } = asked;
  const gist = answer.type === 'text' ? tidy(answer.text) : '';
  const tooLong = lengthOf(gist) > maxLengthFor(limit);
  const usable = gist !== '' && !tooLong;

  let result: GistResult;
  if (answer.type === 'aborted') result = { outcome: 'aborted' };
  else if (!usable) result = { outcome: 'failed' };
  else if (gist === noTopic) result = { outcome: 'no-topic' };
  else result = { outcome: 'titled', text: gist };

  // 模型答了、但答的不是概括的，在模型调用表里算 empty，和出错的分开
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
      ...(answer.type === 'text' && gist === '' ? { empty: true } : {}),
    },
    'title.end',
  );
  return result;
}

/** 能包住整个概括的引号 */
const quotes = ['「」', '『』', '《》', '“”', '""', "''"];

/**
 * 整理模型的输出：取第一个不是空白的行，连续的空白合成一个空格，去掉包着整个概括的一对引号和末尾的句号（句号在引号里面、
 * 外面都算）
 */
function tidy(output: string): string {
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
