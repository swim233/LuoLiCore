import {
  generateTitle,
  type Logger,
  type Message,
  type PromptSource,
  type Storage,
  type TitleMessage,
  type TitleSettings,
} from '../core/index.js';
import type { StorageChange } from './observed-storage.js';
import { messageText } from './parts.js';
import type { ReplyListener } from './sessions.js';
import type { WebState } from './web-state.js';

// 网页、CLI 会话的标题：建会话时先用第一句的开头（见 chat.ts），一次回复正常完成以后在后台让模型生成一个（核心的
// generateTitle），换掉它。标题和还能试几次都在 web.db 里（web-state.ts）；Telegram 会话在那里没有一行，自然不生成。

/** 给模型的对话最多取历史里最近多少条 */
const maxMessages = 20;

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
  logger,
  notify,
}: {
  storage: Pick<Storage, 'openConversation'>;
  webState: Pick<WebState, 'titleTries' | 'finishTitle' | 'missTitle'>;
  prompts: PromptSource;
  /** 每次生成开始时取一份 */
  settings: () => TitleSettings;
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
    const result = await generateTitle({
      conversationId,
      store,
      messages: dialogueOf(entries.map(({ message }) => message)),
      prompts,
      settings: settings(),
      logger,
      abortSignal: closing.signal,
    });
    if (result.outcome === 'aborted') return;
    if (result.outcome === 'titled') {
      webState.finishTitle(conversationId, result.title);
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
        // 读历史、取设置、写 web.db 出错（generateTitle 从不抛错）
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

/** 历史里的消息整理成给模型的对话：不要事件、没说完的回复和什么都不剩的条，其余的只留文字，图片写「[图片]」 */
function dialogueOf(messages: readonly Message[]): TitleMessage[] {
  return messages.flatMap((message): TitleMessage[] => {
    if (message.role === 'system' || message.metadata?.event || isPartial(message)) return [];
    const text = messageText(message).trim();
    return text === '' ? [] : [{ role: message.role, text }];
  });
}
