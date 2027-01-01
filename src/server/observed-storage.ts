import type { ConversationStore, Memory, Storage } from '../core/index.js';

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
  /**
   * 一个会话的记忆变了：新增、更新、删除、清空、放回、恢复（ADR-0019）、合并；清留底不算。shared 时变的是合并后的那份
   * （ADR-0042），用它的每个会话都跟着变，只通知一次，conversationId 是在哪个会话里动的
   */
  | { type: 'memory'; conversationId: string; shared?: true }
  /** 哪些会话用合并后的那份变了：合并、撤销、owner 换了人（ADR-0042）。许多会话的记忆一起换掉，只通知一次 */
  | { type: 'memory-sharing' };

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

  /** 记忆变了；动过的那几条里有 origin 的，变的是合并后的那份 */
  const memoryChanged = (conversationId: string, [first]: readonly Memory[]) =>
    notify({
      type: 'memory',
      conversationId,
      ...(first?.origin === undefined ? {} : { shared: true }),
    });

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
    sharedMemory: () => store.sharedMemory(),
    async add(message, seq, unanswered) {
      await store.add(message, seq, unanswered);
      notify({ type: 'message', conversationId, messageId: message.id, edited: false });
    },
    async update(id, change) {
      const updated = await store.update(id, change);
      if (updated) notify({ type: 'message', conversationId, messageId: id, edited: true });
      return updated;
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
    saveSourceNames: (sources) => storage.saveSourceNames(sources),
    getTask: (id) => storage.getTask(id),
    getTaskByRef: (ref) => storage.getTaskByRef(ref),
    listTasks: (filter) => storage.listTasks(filter),
    dueTasks: (at) => storage.dueTasks(at),
    nextDueAt: () => storage.nextDueAt(),
    unansweredEvents: () => storage.unansweredEvents(),
    markAnswered: (conversationId, before) => storage.markAnswered(conversationId, before),
    dropUnanswered: (messageId) => storage.dropUnanswered(messageId),
    // 记忆与留底（ADR-0019）：真的改了记忆才通知（更新没找到那一条、删除有不存在的、清空了 0 条、
    // 放回了 0 条、恢复没成都不通知）；清留底不通知
    listMemories: (conversationId) => storage.listMemories(conversationId),
    countMemories: (conversationId) => storage.countMemories(conversationId),
    memoryDigest: (conversationId) => storage.memoryDigest(conversationId),
    async addMemory(memory) {
      const added = await storage.addMemory(memory);
      memoryChanged(memory.conversationId, [added]);
      return added;
    },
    async updateMemory(update) {
      const updated = await storage.updateMemory(update);
      if (updated) memoryChanged(update.conversationId, [updated]);
      return updated;
    },
    async deleteMemories(deletion) {
      const result = await storage.deleteMemories(deletion);
      if ('deleted' in result && result.deleted.length > 0) {
        memoryChanged(deletion.conversationId, result.deleted);
      }
      return result;
    },
    async clearMemories(conversationId) {
      const cleared = await storage.clearMemories(conversationId);
      if (cleared.length > 0) memoryChanged(conversationId, cleared);
      return cleared;
    },
    async putBackMemories(conversationId, memories) {
      const result = await storage.putBackMemories(conversationId, memories);
      if (result.restored.length > 0) memoryChanged(conversationId, result.restored);
      return result;
    },
    listMemoryBackups: (conversationId, options) =>
      storage.listMemoryBackups(conversationId, options),
    async restoreMemoryBackup(conversationId, backupId) {
      const result = await storage.restoreMemoryBackup(conversationId, backupId);
      if ('restored' in result) memoryChanged(conversationId, [result.restored]);
      return result;
    },
    pruneMemoryBackups: (before) => storage.pruneMemoryBackups(before),
    // 合并往事：写了才通知（冲突时什么都没写）
    async mergeMemories(merge) {
      const result = await storage.mergeMemories(merge);
      if ('merged' in result) {
        const { digest, updated, deleted } = result.merged;
        memoryChanged(merge.conversationId, [...(digest ? [digest] : []), ...updated, ...deleted]);
      }
      return result;
    },
    // 几个会话的记忆合并成一份（ADR-0042）：真的换了才通知
    sharedMemoryJoin: (conversationId) => storage.sharedMemoryJoin(conversationId),
    memoryJoins: () => storage.memoryJoins(),
    previewMemoryJoin: (owner) => storage.previewMemoryJoin(owner),
    async joinMemories(join) {
      const joined = await storage.joinMemories(join);
      if (joined) notify({ type: 'memory-sharing' });
      return joined;
    },
    async undoMemoryJoin(undo) {
      const result = await storage.undoMemoryJoin(undo);
      if ('undone' in result) notify({ type: 'memory-sharing' });
      return result;
    },
    async leaveSharedMemory() {
      const left = await storage.leaveSharedMemory();
      if (left.length > 0) notify({ type: 'memory-sharing' });
      return left;
    },
    // 合并以后的整理：改了记忆的由 mergeMemories 通知，开始、结束由做的那边另推（见 memories/merge.ts）
    pendingMemoryTidy: () => storage.pendingMemoryTidy(),
    startMemoryTidy: (join) => storage.startMemoryTidy(join),
    cancelMemoryTidy: (join) => storage.cancelMemoryTidy(join),
    finishMemoryTidy: (join, at) => storage.finishMemoryTidy(join, at),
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
