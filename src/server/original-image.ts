import { isToolUIPart } from 'ai';
import { z } from 'zod';
import {
  contentHashOf,
  defineTool,
  dismissedMark,
  imageMediaTypeOf,
  isStoredToolContent,
  seenMessages,
  TextAndImages,
  toolContentImages,
  ToolError,
  type FileStore,
  type Message,
  type NewFile,
  type Storage,
  type ToolDefinition,
} from '../core/index.js';
import { createReplyRecords } from './reply-records.js';

// 再看原图的工具 get_original_image「查看原图」：开着图片的描述时，请求里的图多半以描述代替（核心的 caption-view.ts），
// 她按编号（内容哈希的前 8 位）取回原图。原图只在这一次回复交给模型（TextAndImages 的 transient，同 send_file 附的
// 图），以后的回复里只剩结果的文字。由核心服务提供，所有会话都有；图像描述生成关着时这一次回复不给（设置来源的
// disabledTools）。说明、参数说明、结果、报错的字是用户逐句审过的

export const originalImageToolName = 'get_original_image';

/** 一次最多几张、一次回复合计最多几张 */
const originalImageLimits = { perCall: 5, perReply: 10 } as const;

const { perCall, perReply } = originalImageLimits;

const description = `此工具用于查看会话中图片的原图。消息中的图片多以文字描述代替，需要描述中没有的细节时使用。填写图片的编号，一次最多 ${perCall} 张；原图仅在本次回复中可见，本次回复合计最多查看 ${perReply} 张。`;

// 编号：8 位十六进制，前面的 # 可有可无，不分大小写（全角的 ＃ 不认，同记忆、任务的编号）。也写进发给模型的参数结构，
// 所以大小写写在字符组里，不用 i 标志（转成 JSON Schema 时标志会丢掉）
const idPattern = /^#?[0-9a-fA-F]{8}$/;

/** 编号整理成 8 位小写十六进制（不带 #）；认不出时为 undefined（界面摘要里才会有：还没有结果、参数不对时） */
function parseImageId(text: string): string | undefined {
  const trimmed = text.trim();
  return idPattern.test(trimmed) ? trimmed.replace(/^#/, '').toLowerCase() : undefined;
}

/**
 * 一次回复看过哪几张原图（按内容哈希），每次回复各记各的（见 reply-records.ts）。她和她派的各个 worker 各看各的，看过
 * 哪几张分开记；张数合在一起算
 */
export type ViewedImages = {
  /**
   * 这个会话这一次回复里这一方看过的：workerId 不给时是她自己。total 是此刻各方合计的张数，
   * 同一张图几方都看过时各算一张
   */
  of(
    conversationId: string,
    replyId: string,
    workerId?: string,
  ): { hashes: Set<string>; total: () => number };
};

/** active：一次回复是不是还没完（见 reply-records.ts） */
export function createViewedImages(active?: (replyId: string) => boolean): ViewedImages {
  const replies = createReplyRecords(() => new Map<string, Set<string>>(), active);
  return {
    of(conversationId, replyId, workerId = '') {
      const viewers = replies.of(conversationId, replyId);
      let hashes = viewers.get(workerId);
      if (!hashes) {
        hashes = new Set();
        viewers.set(workerId, hashes);
      }
      return {
        hashes,
        total: () => [...viewers.values()].reduce((sum, { size }) => sum + size, 0),
      };
    },
  };
}

/** 这个工具要的：找消息、查描述的存储，读原图的文件存储，一次回复看过哪几张 */
export type OriginalImageDeps = {
  storage: Pick<Storage, 'openConversation' | 'imageCaptions'>;
  fileStore: Pick<FileStore, 'read'>;
  viewed: ViewedImages;
};

/** 会话里找到的一张图：地址，和它有没有被模型拒收过（某条消息的 metadata 的 unreadableFiles 里有它） */
type Found = { url: string; rejected: boolean };

/**
 * 在会话里找内容哈希以 prefix 开头的图：用户消息里的图、用户消息记下的被回复的图（含现下载的）、存进历史的工具结果
 * 里的图（哪一段的都行）。stored 是存下的 JSON 里含有这串地址开头的消息（几个编号的一起），最近的在前（见
 * ConversationStore 的 findContaining），seen 是它们在上下文里的样子（见核心的 seenMessages）：移除了的消息里的图、只因为
 * 回复了它才记下的图都不在里面。在 seen 的图里取最近出现的那一张（同一条里取靠后的）。只在文字里提到、别的 metadata 里有
 * 的不算。没有时为 undefined
 */
function findImage(
  { seen, stored }: { seen: readonly Message[]; stored: readonly Message[] },
  prefix: string,
): Found | undefined {
  const matches = (url: string) =>
    contentHashOf(url)?.startsWith(prefix) === true && imageMediaTypeOf(url) !== undefined;
  for (const message of seen) {
    // 被回复的图（记在 replyTo 里的，见核心的 replied.ts）算在这条消息自己的图前面
    const urls: string[] =
      message.role === 'user'
        ? (message.metadata?.replyTo?.images ?? []).map(({ url }) => url)
        : [];
    for (const part of message.parts) {
      if (part.type === 'file' && message.role === 'user') urls.push(part.url);
      if (
        isToolUIPart(part) &&
        part.state === 'output-available' &&
        isStoredToolContent(part.output)
      ) {
        urls.push(...toolContentImages(part.output).map(({ url }) => url));
      }
    }
    const url = urls.findLast(matches);
    if (url === undefined) continue;
    return {
      url,
      rejected: stored.some((one) => one.metadata?.unreadableFiles?.includes(url) === true),
    };
  }
  return undefined;
}

/**
 * 造这个工具，把要的东西传进去。给的是取值函数：工具在服务启动时就要装配，执行时才取
 */
export function createOriginalImageTool(deps: () => OriginalImageDeps): ToolDefinition {
  return defineTool({
    name: originalImageToolName,
    title: '查看原图',
    description,
    input: z.object({
      ids: z
        .array(z.string().regex(idPattern))
        .min(1)
        .max(perCall)
        .describe('图片的编号，即「#」后的 8 位字符。'),
    }),
    history: 'full',
    // 她填的编号，整理成 #3f9c2a7b，重复的去掉，用顿号连
    summary: ({ input }) => {
      const shown = [
        ...new Set(
          input.ids.map((text) => {
            const id = parseImageId(text);
            return id === undefined ? text.trim() : `#${id}`;
          }),
        ),
      ].filter((text) => text !== '');
      return shown.length > 0 ? shown.join('、') : undefined;
    },
    async execute({ ids }, ctx) {
      const { storage, fileStore, viewed } = deps();
      // 参数已经照格式查过；同一次里重复的算一个
      const prefixes = [...new Set(ids.map((text) => parseImageId(text)!))];
      const conversationId = ctx.conversation.id;
      const store =
        conversationId === undefined ? undefined : await storage.openConversation(conversationId);
      // 几个编号、移除了的消息一起找：只扫一遍会话
      const stored = store
        ? await store.findContaining([
            ...prefixes.map((prefix) => `luoli-file:${prefix}`),
            dismissedMark,
          ])
        : [];
      const candidates = { seen: seenMessages(stored), stored };
      const { hashes: seen, total } = viewed.of(conversationId ?? '', ctx.replyId, ctx.workerId);
      const attached: Array<{ ref: string; file: NewFile }> = [];
      const problems: string[] = [];
      let full = false;
      for (const prefix of prefixes) {
        const ref = `#${prefix}`;
        const found = findImage(candidates, prefix);
        if (!found) {
          problems.push(`${ref} 不是本会话中的图片`);
          continue;
        }
        const hash = contentHashOf(found.url)!;
        const unreadable =
          found.rejected || (await storage.imageCaptions([hash]))[0]?.status === 'unreadable';
        if (unreadable) {
          problems.push(`${ref} 的原图无法读取`);
          continue;
        }
        // 看过没有、到没到上限：判断和记下之间没有 await，同一步里并发的几次调用也不会多给
        if (seen.has(hash)) {
          problems.push(`${ref} 已在本次回复中查看过`);
          continue;
        }
        if (total() >= perReply) {
          if (!full) problems.push(`本次回复已查看 ${perReply} 张原图，已达上限`);
          full = true;
          continue;
        }
        seen.add(hash);
        const data = await fileStore.read(found.url);
        if (data === undefined) {
          seen.delete(hash);
          problems.push(`${ref} 的原图已丢失`);
          continue;
        }
        attached.push({ ref, file: { data, mediaType: imageMediaTypeOf(found.url)! } });
      }
      if (attached.length === 0) throw new ToolError(problems.join('\n'));
      const head = `已附上 ${attached.length} 张原图：${attached.map(({ ref }) => ref).join('、')}`;
      return new TextAndImages({
        text: [head, ...problems].join('\n'),
        transient: { images: attached.map(({ file }) => file) },
      });
    },
  });
}
