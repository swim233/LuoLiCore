import {
  generateGist,
  type GistSettings,
  type Logger,
  type Message,
  type PromptSource,
  type Storage,
} from '../core/index.js';
import type { GistQueue } from './gists/queue.js';
import type { StorageChange } from './observed-storage.js';
import { messageText } from './parts.js';
import type { ReplyListener } from './sessions.js';
import type { WebState } from './web-state.js';

// 网页、CLI 会话的标题：建会话时先用第一句的开头（见 chat.ts），一次回复正常完成以后在后台让模型概括最近的对话（核心的
// generateGist），换掉它。标题和还能试几次都在 web.db 里（web-state.ts）；Telegram 会话在那里没有一行，自然不生成。

/** 标题大约几个字以内；任务、worker 的标题也是 */
export const titleLimit = 12;

/** 给模型的对话最多取历史里最近多少条，每条最多取几个字（按码点数） */
const maxMessages = 20;
const maxMessageChars = 1000;

export type Titles = {
  /** 旁听回复：一次回复结束时看一次要不要生成，不等它做完（见 sessions.ts 的 onReply） */
  replyListener: ReplyListener;
  /** 中止进行中的生成并等它们收尾；之后完成的回复不再生成 */
  close(): Promise<void>;
};

/**
 * 标题的生成。同一个会话同时只有一个：途中又完成了一次回复，那一次不另外生成。生成好了写标题、以后不再生成；没有
 * 主题、失败了少一次机会，下一次回复完成后再试；被 close 中止的不算一次。出什么错都只记日志
 */
export function createTitles({
  storage,
  webState,
  prompts,
  settings,
  queue,
  logger,
  notify,
}: {
  storage: Pick<Storage, 'openConversation'>;
  webState: Pick<WebState, 'titleTries' | 'finishTitle' | 'missTitle'>;
  prompts: PromptSource;
  /** 每次生成开始时取一份 */
  settings: () => GistSettings;
  /** 和任务、worker 的概括合用的一个队；插在它们前面，不等它们排完 */
  queue: GistQueue;
  logger: Logger;
  /** 标题换掉以后，让会话列表的那一行重新推一次（服务里是 relay.onChange） */
  notify: (change: StorageChange) => void;
}): Titles {
  // 正在生成的：会话 id → 做完时兑现，从不失败
  const running = new Map<string, Promise<void>>();
  const closing = new AbortController();

  async function generate(conversationId: string, replyId: string): Promise<void> {
    const store = await storage.openConversation(conversationId);
    // 会话管理在核心的流读到结尾以后才说回复结束，核心在那之前已经写好历史。没写进去的（丢掉的、一个字都没有就
    // 出错或中止的）、只写了一半的，都不算完成了一次回复
    const reply = await store.entry(replyId);
    if (!reply || isPartial(reply.message)) return;
    const { entries } = await store.page({ before: reply.seq + 1, limit: maxMessages });
    const text = dialogueText(entries.map(({ message }) => message));
    const result = await queue(
      async () =>
        generateGist({
          conversationId,
          store,
          text,
          limit: titleLimit,
          prompts,
          settings: settings(),
          logger,
          abortSignal: closing.signal,
        }),
      { first: true },
    );
    if (result.outcome === 'aborted') return;
    if (result.outcome === 'titled') {
      webState.finishTitle(conversationId, result.text);
      notify({ type: 'conversation', conversationId });
    } else {
      webState.missTitle(conversationId);
    }
  }

  function replied(conversationId: string, replyId: string): void {
    if (closing.signal.aborted || running.has(conversationId)) return;
    if (webState.titleTries(conversationId) === 0) return;
    const task = generate(conversationId, replyId)
      .catch((error: unknown) => {
        // 读历史、取设置、写 web.db 出错（generateGist 从不抛错）
        logger.warn(
          {
            conversationId,
            error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          },
          'title.failed',
        );
      })
      .finally(() => running.delete(conversationId));
    running.set(conversationId, task);
  }

  return {
    replyListener({ conversationId }) {
      let replyId: string | undefined;
      return {
        chunk(chunk) {
          if (chunk.type === 'start' && chunk.messageId !== undefined) replyId = chunk.messageId;
        },
        end() {
          if (replyId !== undefined) replied(conversationId, replyId);
        },
      };
    },
    async close() {
      closing.abort();
      await Promise.all(running.values());
    },
  };
}

/** 出错、中止的回复：只写了已经输出的那一部分 */
const isPartial = ({ metadata }: Message) =>
  metadata?.failed === true || metadata?.aborted === true;

/**
 * 历史里的消息整理成给模型的对话：不要事件、没说完的回复和什么都不剩的条，其余的只留文字，图片写「[图片]」。每条写明是谁
 * 说的，之间空一行；太长的截断，末尾加「…」。一条都不剩时是空的
 */
function dialogueText(messages: readonly Message[]): string {
  return messages
    .flatMap((message) => {
      if (message.role === 'system' || message.metadata?.event || isPartial(message)) return [];
      const text = messageText(message).trim();
      if (text === '') return [];
      const chars = [...text];
      const shown =
        chars.length > maxMessageChars ? `${chars.slice(0, maxMessageChars).join('')}…` : text;
      return [`${message.role === 'user' ? '用户' : '助手'}：${shown}`];
    })
    .join('\n\n');
}
