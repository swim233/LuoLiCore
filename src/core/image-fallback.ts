import { APICallError, isToolUIPart, RetryError, type TextStreamPart, type ToolSet } from 'ai';
import type { ContextHistory } from './dismissed.js';
import { failureOf } from './failure.js';
import { imageMediaTypeOf } from './files.js';
import type { Message } from './message.js';
import { isStoredToolContent, toolContentImages } from './tool-content.js';

type Part = TextStreamPart<ToolSet>;

// 模型服务拒收请求的状态码：图片损坏、格式或尺寸不被接受时常见这几种
const rejectedStatus = new Set([400, 413, 422]);

/**
 * 请求被模型服务拒收（400、413、422）；先重试过、最后一次是这种的也算。内容过滤、余额不足也可能回这几种，不算：和图、
 * 参数无关，过后再发可能就通过
 */
export function isRejectedRequest(error: unknown): boolean {
  if (RetryError.isInstance(error)) return isRejectedRequest(error.lastError);
  if (!APICallError.isInstance(error) || !rejectedStatus.has(error.statusCode ?? 0)) return false;
  const { kind } = failureOf(error);
  return kind !== 'content-filter' && kind !== 'balance';
}

/**
 * 没开图片的描述时，用户消息里的一张图可不可疑：在最后一条助手消息之后的（sinceReply 里的），和过后补上的（metadata 的
 * filledImages，不管在哪一条都算：后面的回复可能是补上之前的，那次没有发过它）。
 * sinceReply 是 dismissed.ts 的 ContextHistory 给的，不在这次请求的历史里自己找那条助手消息：它移出了上下文时不在里面，
 * 会找到更早的一条，已经被接受过的图又变得可疑
 */
export function suspectRule(
  sinceReply: ContextHistory['sinceReply'],
): (message: Message, url: string) => boolean {
  // 照 id 认：这次请求里的历史和 sinceReply 是分别算出来的，同一条消息不一定是同一个对象
  const recent = new Set(sinceReply.map(({ id }) => id));
  return ({ id, role, metadata }, url) =>
    role === 'user' && (recent.has(id) || (metadata?.filledImages ?? []).includes(url));
}

/**
 * 可疑图片：照 suspect 可疑、还没被标记的 `luoli-file:` 图片，按消息 id 分组。读不到的文件、不是图片的地址不算（发给模型的
 * 是「[图片已丢失]」，见 inlineFiles）。messages 是这次请求里的历史。
 * 给了 sent（开着图片的描述时：这一次真的以原图发出去的图，按消息 id，见 caption-view.ts 的 describeImages）时只看
 * 它，不管 suspect；描述是文字，不算。读不到的同样不算
 */
export async function suspectImages(
  messages: readonly Message[],
  suspect: (message: Message, url: string) => boolean,
  readable: (url: string) => Promise<boolean>,
  sent?: ReadonlyMap<string, readonly string[]>,
): Promise<Map<string, string[]>> {
  const candidates =
    sent ??
    new Map(
      messages.map((message) => [
        message.id,
        imagesOf(message).filter(
          (url) =>
            imageMediaTypeOf(url) !== undefined &&
            suspect(message, url) &&
            !message.metadata?.unreadableFiles?.includes(url),
        ),
      ]),
    );
  const suspects = new Map<string, string[]>();
  for (const [id, urls] of candidates) {
    const found: string[] = [];
    for (const url of new Set(urls)) if (await readable(url)) found.push(url);
    if (found.length > 0) suspects.set(id, found);
  }
  return suspects;
}

/** 一条消息里的图的地址：文件部件，工具结果里存进文件存储的 */
const imagesOf = ({ parts }: Message): string[] =>
  parts.flatMap((part) => {
    if (part.type === 'file') return [part.url];
    if (!isToolUIPart(part) || part.state !== 'output-available') return [];
    return isStoredToolContent(part.output)
      ? toolContentImages(part.output).map(({ url }) => url)
      : [];
  });

/** 给消息的 metadata 加上无法读取的图片标记（与已有的合并），其他字段不变 */
export function withUnreadable(message: Message, urls: string[]): Message {
  const metadata = message.metadata!;
  const unreadableFiles = [...new Set([...(metadata.unreadableFiles ?? []), ...urls])];
  return { ...message, metadata: { ...metadata, unreadableFiles } };
}

/**
 * 包住第一次请求的流：出现任何输出之前先攒着开头的段（start-step 等；整个流的 start 段照常放出）。
 * 还没输出就出错时问 recover：它给出新的流，就丢掉攒着的段和这个错误，改读新的流（跳过它的
 * start 段，已经放出过）；否则照原样放出。最多换一次
 */
export function withFallback(
  first: ReadableStream<Part>,
  recover: (error: unknown) => Promise<ReadableStream<Part> | undefined>,
): ReadableStream<Part> {
  let reader = first.getReader();
  // 还在等第一段输出；一旦有输出、出错或结束就不再攒，也不再换
  let deciding = true;
  let held: Part[] = [];
  // 换成的新流开头的 start 段不再放出
  let skipStart = false;
  return new ReadableStream<Part>({
    async pull(controller) {
      for (;;) {
        const next = await reader.read();
        if (next.done) {
          for (const part of held) controller.enqueue(part);
          held = [];
          controller.close();
          return;
        }
        const part = next.value;
        if (skipStart && part.type === 'start') {
          skipStart = false;
          continue;
        }
        if (!deciding || part.type === 'start') {
          controller.enqueue(part);
          return;
        }
        if (part.type === 'error') {
          deciding = false;
          const replacement = await recover(part.error);
          if (replacement) {
            // 第一次请求出错后流就结束了；读完再换
            while (!(await reader.read()).done);
            held = [];
            reader = replacement.getReader();
            skipStart = true;
            continue;
          }
        }
        if (part.type === 'error' || !isQuiet(part)) {
          deciding = false;
          for (const item of held) controller.enqueue(item);
          held = [];
          controller.enqueue(part);
          return;
        }
        held.push(part);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

// 还不算输出的段：流与步骤的开始、内容段的起止、空的增量
function isQuiet(part: Part): boolean {
  switch (part.type) {
    case 'start-step':
    case 'text-start':
    case 'text-end':
    case 'reasoning-start':
    case 'reasoning-end':
    case 'raw':
      return true;
    case 'text-delta':
    case 'reasoning-delta':
      return part.text === '';
    default:
      return false;
  }
}
