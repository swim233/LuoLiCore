/**
 * 按回复分开记的东西（「一次回复最多几次」数到了几、看过哪几张图）：会话、回复的 id 各一份，第一次要时用 create 建。
 * 只在内存里。
 *
 * 一个会话同时只有一个回复，但以前的回复派出的 worker 可能还在后台做（记在派它的那次回复下），所以同一个会话里可能有几份。
 * active 说一次回复是不是还没完（它自己在进行，或者它派的 worker 还没结束）：同一个会话里又有别的回复要记时，完了的
 * 那几份丢掉，所以记着的不超过用过的会话数加上还没完的回复数
 */
export type ReplyRecords<T> = {
  of(conversationId: string, replyId: string): T;
  /** 这个会话的都丢掉 */
  forget(conversationId: string): void;
};

export function createReplyRecords<T>(
  create: () => T,
  active: (replyId: string) => boolean = () => false,
): ReplyRecords<T> {
  const conversations = new Map<string, Map<string, T>>();
  return {
    of(conversationId, replyId) {
      let records = conversations.get(conversationId);
      if (!records) conversations.set(conversationId, (records = new Map<string, T>()));
      let record = records.get(replyId);
      if (record === undefined) {
        for (const other of records.keys()) if (!active(other)) records.delete(other);
        record = create();
        records.set(replyId, record);
      }
      return record;
    },
    forget: (conversationId) => void conversations.delete(conversationId),
  };
}
