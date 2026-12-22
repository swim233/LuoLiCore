import type { ConversationStore, Storage } from '../core/index.js';

/** 存储里发生的一次写入（只说是什么、在哪，不带内容） */
export type StorageChange =
  /** 会话新建、改了标题、切了新段（含把空的当前段改成清空的段） */
  | { type: 'conversation'; conversationId: string }
  /** 写入了一条消息（edited 为 false），或改了一条已有的消息（true） */
  | { type: 'message'; conversationId: string; messageId: string; edited: boolean }
  /** 记了一次模型调用 */
  | { type: 'call'; conversationId: string }
  /** 新建或改了一个任务（到点、完成、取消） */
  | { type: 'task'; conversationId: string; taskId: number }
  /** 一个会话的记忆变了：新增、更新、删除、清空、放回、恢复（ADR-0019）、合并；清留底不算 */
  | { type: 'memory'; conversationId: string };

/**
 * 给核心的存储包一层：写入成功之后调用 onChange，说明写了什么。读取与写入本身原样转给里面的
 * 存储，行为不变（写入出错照样抛出，不通知）；onChange 抛错只会被吞掉，不影响写入。
 * 洛璃服务里，Telegram 前端和会话管理都用包过的这份，核心和 Telegram 不用为通知改代码。
 * 每个方法都显式转发：核心以后加了写入的方法，这里不改就编译不过，不会漏掉通知
 */
export function observeStorage(
  storage: Storage,
  onChange: (change: StorageChange) => void,
): Storage {
  const notify = (change: StorageChange) => {
    try {
      onChange(change);
    } catch {
      // 通知出错不影响写入
    }
  };

  const observe = (conversationId: string, store: ConversationStore): ConversationStore => ({
    list: (range) => store.list(range),
    entries: (range) => store.entries(range),
    last: () => store.last(),
    first: () => store.first(),
    speakerActivity: (authorId) => store.speakerActivity(authorId),
    speakerCount: () => store.speakerCount(),
    get: (id) => store.get(id),
    entry: (id) => store.entry(id),
    page: (options) => store.page(options),
    count: (options) => store.count(options),
    findByPlatformMessageId: (platformMessageId) =>
      store.findByPlatformMessageId(platformMessageId),
    findContaining: (texts) => store.findContaining(texts),
    reserve: () => store.reserve(),
    currentSegment: () => store.currentSegment(),
    segments: () => store.segments(),
    calls: () => store.calls(),
    recordToolCall: (call) => store.recordToolCall(call),
    toolCalls: () => store.toolCalls(),
    memories: () => store.memories(),
    memoryDigest: () => store.memoryDigest(),
    async add(message, seq) {
      await store.add(message, seq);
      notify({ type: 'message', conversationId, messageId: message.id, edited: false });
    },
    async update(message) {
      await store.update(message);
      notify({ type: 'message', conversationId, messageId: message.id, edited: true });
    },
    async addSegment(segment) {
      const added = await store.addSegment(segment);
      if (added) notify({ type: 'conversation', conversationId });
      return added;
    },
    async clearSegment(segment) {
      const cleared = await store.clearSegment(segment);
      if (cleared) notify({ type: 'conversation', conversationId });
      return cleared;
    },
    async recordCall(call) {
      await store.recordCall(call);
      notify({ type: 'call', conversationId });
    },
  });

  return {
    openConversation: async (id) => observe(id, await storage.openConversation(id)),
    findConversation: (platform, platformConversationId) =>
      storage.findConversation(platform, platformConversationId),
    listConversations: (platform) => storage.listConversations(platform),
    latestSpeaker: (platform, query) => storage.latestSpeaker(platform, query),
    speakers: (platform) => storage.speakers(platform),
    overviews: (options) => storage.overviews(options),
    overview: (id, options) => storage.overview(id, options),
    callSummary: (since) => storage.callSummary(since),
    callTotals: (ranges) => storage.callTotals(ranges),
    firstCallAt: () => storage.firstCallAt(),
    toolCallTotals: (since) => storage.toolCallTotals(since),
    lastReply: () => storage.lastReply(),
    getTask: (id) => storage.getTask(id),
    getTaskByRef: (ref) => storage.getTaskByRef(ref),
    listTasks: (filter) => storage.listTasks(filter),
    dueTasks: (at) => storage.dueTasks(at),
    nextDueAt: () => storage.nextDueAt(),
    // 记忆与留底（ADR-0019）：真的改了记忆才通知（更新没找到那一条、删除有不存在的、清空了 0 条、
    // 放回了 0 条、恢复没成都不通知）；清留底不通知
    listMemories: (conversationId) => storage.listMemories(conversationId),
    countMemories: (conversationId) => storage.countMemories(conversationId),
    memoryDigest: (conversationId) => storage.memoryDigest(conversationId),
    async addMemory(memory) {
      const added = await storage.addMemory(memory);
      notify({ type: 'memory', conversationId: memory.conversationId });
      return added;
    },
    async updateMemory(update) {
      const updated = await storage.updateMemory(update);
      if (updated) notify({ type: 'memory', conversationId: update.conversationId });
      return updated;
    },
    async deleteMemories(deletion) {
      const result = await storage.deleteMemories(deletion);
      if ('deleted' in result && result.deleted.length > 0) {
        notify({ type: 'memory', conversationId: deletion.conversationId });
      }
      return result;
    },
    async clearMemories(conversationId) {
      const cleared = await storage.clearMemories(conversationId);
      if (cleared.length > 0) notify({ type: 'memory', conversationId });
      return cleared;
    },
    async putBackMemories(conversationId, memories) {
      const result = await storage.putBackMemories(conversationId, memories);
      if (result.restored.length > 0) notify({ type: 'memory', conversationId });
      return result;
    },
    listMemoryBackups: (conversationId, options) =>
      storage.listMemoryBackups(conversationId, options),
    async restoreMemoryBackup(conversationId, backupId) {
      const result = await storage.restoreMemoryBackup(conversationId, backupId);
      if ('restored' in result) notify({ type: 'memory', conversationId });
      return result;
    },
    pruneMemoryBackups: (before) => storage.pruneMemoryBackups(before),
    // 合并记忆：写了才通知（冲突时什么都没写）
    async mergeMemories(merge) {
      const result = await storage.mergeMemories(merge);
      if ('merged' in result) notify({ type: 'memory', conversationId: merge.conversationId });
      return result;
    },
    lastScheduledMerge: () => storage.lastScheduledMerge(),
    setLastScheduledMerge: (at) => storage.setLastScheduledMerge(at),
    // 图片的描述：所有会话共用，不属于哪个会话，不通知（面板要看时再加）
    imageCaptions: (hashes) => storage.imageCaptions(hashes),
    putImageCaption: (caption) => storage.putImageCaption(caption),
    fileUpload: (account, hash) => storage.fileUpload(account, hash),
    putFileUpload: (upload) => storage.putFileUpload(upload),
    deleteFileUploads: (account, fileIds) => storage.deleteFileUploads(account, fileIds),
    async createTask(input) {
      const task = await storage.createTask(input);
      notify({ type: 'task', conversationId: task.conversationId, taskId: task.id });
      return task;
    },
    async updateTask(id, changes) {
      const task = await storage.updateTask(id, changes);
      notify({ type: 'task', conversationId: task.conversationId, taskId: task.id });
      return task;
    },
    close: () => storage.close(),
    async createConversation(conversation) {
      const id = await storage.createConversation(conversation);
      notify({ type: 'conversation', conversationId: id });
      return id;
    },
    async updateTitle(id, title) {
      await storage.updateTitle(id, title);
      notify({ type: 'conversation', conversationId: id });
    },
  };
}
