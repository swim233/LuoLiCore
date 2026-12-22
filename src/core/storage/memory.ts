import { randomUUID } from 'node:crypto';
import { generateId } from 'ai';
import type { Author, Message } from '../message.js';
import { newRef as randomRef, pickRef } from '../refs.js';
import { emptyTokensByPurpose, replyTimingOf, type ReplyTimingTotals } from './call-summary.js';
import { DuplicateMessageError } from './errors.js';
import { normalizeMemory, sameMemory } from './memories.js';
import { speakerOf, speakerUsername } from './speakers.js';
import { isoTime, matchesTask, normalizeChanges, normalizeSchedule, taskSource } from './tasks.js';
import type {
  ConversationOverview,
  ConversationStore,
  FileUpload,
  ImageCaption,
  Memory,
  MemoryActor,
  MemoryBackup,
  MessageGlance,
  ModelCall,
  ModelCallSummary,
  NewSegment,
  Storage,
  StorageOptions,
  StoredMessage,
  StoredSegment,
  Task,
  ToolCall,
  ToolCallTotals,
} from './types.js';

// createdAt 对应 SQLite 的 created_at 列：消息自带的时间，没带时取写入时间
type Row = { seq: number; message: Message; createdAt: string; addedAt: number };

/** 一个会话在内存里的全部数据 */
type Data = {
  title?: string;
  /** 会话建立的时间 */
  createdAt: string;
  rows: Row[];
  segments: StoredSegment[];
  calls: ModelCall[];
  toolCalls: ToolCall[];
  /**
   * 记忆，order 是写入的先后（对应 SQLite 的 id），新增的时间相同时用它分先后。往事（digest）也在里面，至多一条
   */
  memories: Array<{ memory: Memory; order: number }>;
  /** 留底，按写入先后 */
  backups: MemoryBackup[];
};

// 写入顺序计数，「最后一条消息最新」时间相同时用它分先后（对应 SQLite 的 rowid）
let addCounter = 0;

// 记忆的写入顺序计数（对应 SQLite memories 的 id）
let memoryCounter = 0;

/** 概览里最后一条消息的文字默认取多少个字符，同 SQLite 存储 */
const defaultTextChars = 200;

/**
 * 内存里的一个新会话（已有第一段），语义与 SQLite 实现一致（含序号预留、重复序号报错）。
 * 存取都复制一份：外部改动拿到的消息不影响存储
 */
export function createMemoryStore({ title }: { title?: string } = {}): ConversationStore {
  return memoryStore(newData(title));
}

function newData(title: string | undefined): Data {
  const createdAt = new Date().toISOString();
  return {
    title,
    createdAt,
    rows: [],
    segments: [
      {
        startSeq: 1,
        startReason: 'first',
        conversationTitle: title,
        createdAt,
        sessionId: randomUUID(),
      },
    ],
    calls: [],
    toolCalls: [],
    memories: [],
    backups: [],
  };
}

/** 普通记忆按新增的先后，同一时刻按写入的先后（口径同 SQLite 的 ORDER BY created_at, id）；不含往事 */
function orderedMemories(data: Data): Memory[] {
  return data.memories
    .filter((row) => !row.memory.digest)
    .sort((a, b) =>
      a.memory.createdAt < b.memory.createdAt
        ? -1
        : a.memory.createdAt > b.memory.createdAt
          ? 1
          : a.order - b.order,
    )
    .map((row) => row.memory);
}

/** 往事那一行；没有时为 undefined */
function digestRow(data: Data): { memory: Memory; order: number } | undefined {
  return data.memories.find((row) => row.memory.digest);
}

function storedMessage({ seq, createdAt, message }: Row): StoredMessage {
  return structuredClone({ seq, createdAt, message });
}

function memoryStore(data: Data): ConversationStore {
  const { rows, segments, calls, toolCalls } = data;
  let nextSeq = 1;
  const ordered = () => [...rows].sort((a, b) => a.seq - b.seq);
  const entries: ConversationStore['entries'] = async ({ from, before } = {}) => {
    const inRange = ordered().filter(
      (row) =>
        (from === undefined || row.seq >= from) && (before === undefined || row.seq < before),
    );
    return structuredClone(inRange.map(({ seq, message }) => ({ seq, message })));
  };
  return {
    entries,
    async list(range) {
      return (await entries(range)).map((entry) => entry.message);
    },
    async last() {
      const last = lastRow(rows);
      return last && { seq: last.seq, createdAt: last.createdAt };
    },
    async first() {
      const first = rows.reduce<Row | undefined>((a, b) => (a && a.seq < b.seq ? a : b), undefined);
      return first && { seq: first.seq, createdAt: first.createdAt };
    },
    async speakerActivity(authorId) {
      const times = rows
        .filter(
          (row) => row.message.role === 'user' && row.message.metadata?.author?.id === authorId,
        )
        .map((row) => row.createdAt)
        .sort();
      return times.length === 0
        ? { messages: 0 }
        : { messages: times.length, firstAt: times[0]!, lastAt: times.at(-1)! };
    },
    async speakerCount() {
      const ids = new Set<string>();
      for (const { message } of rows) {
        const id = message.metadata?.author?.id;
        if (id !== undefined && message.role === 'user') ids.add(id);
      }
      return ids.size;
    },
    async add(message, seq = nextSeq++) {
      if (rows.some((row) => row.seq === seq)) throw new Error(`序号 ${seq} 已被使用`);
      // 与 SQLite 的唯一索引一致：同一会话里平台消息 id 不重复
      const platformMessageId = message.metadata?.platformMessageId;
      if (
        platformMessageId !== undefined &&
        rows.some((row) => row.message.metadata?.platformMessageId === platformMessageId)
      ) {
        throw new DuplicateMessageError(platformMessageId);
      }
      rows.push({
        seq,
        message: structuredClone(message),
        createdAt: message.metadata?.createdAt ?? new Date().toISOString(),
        addedAt: ++addCounter,
      });
    },
    async reserve() {
      return nextSeq++;
    },
    async get(id) {
      const row = rows.find((r) => r.message.id === id);
      return row && structuredClone(row.message);
    },
    async entry(id) {
      const row = rows.find((r) => r.message.id === id);
      return row && storedMessage(row);
    },
    async page({ before, limit }) {
      const earlier = ordered().filter((row) => before === undefined || row.seq < before);
      const taken = earlier.slice(Math.max(0, earlier.length - limit));
      return { entries: taken.map(storedMessage), hasMore: earlier.length > taken.length };
    },
    async count({ after = 0, role, excludeEvents = false } = {}) {
      return rows.filter(
        (row) =>
          row.seq > after &&
          (role === undefined || row.message.role === role) &&
          !(excludeEvents && row.message.metadata?.event !== undefined),
      ).length;
    },
    async findByPlatformMessageId(platformMessageId) {
      const row = rows.find((r) => r.message.metadata?.platformMessageId === platformMessageId);
      return row && structuredClone(row.message);
    },
    async findContaining(texts) {
      return rows
        .filter((row) => {
          const json = JSON.stringify(row.message);
          return texts.some((text) => json.includes(text));
        })
        .sort((a, b) => b.seq - a.seq)
        .map((row) => structuredClone(row.message));
    },
    async update(message) {
      const row = rows.find((r) => r.message.id === message.id);
      if (!row) throw new Error(`消息 ${message.id} 不存在`);
      row.message = structuredClone(message);
    },
    async currentSegment() {
      const current = currentOf(segments);
      // 同 SQLite：建会话时就有第一段；一段都没有时出错，不补写
      if (!current) throw new Error('会话没有段');
      return structuredClone(current);
    },
    async segments() {
      if (segments.length === 0) throw new Error('会话没有段');
      return structuredClone([...segments].sort((a, b) => a.startSeq - b.startSeq));
    },
    async addSegment(segment) {
      const { startSeq } = segment;
      if (segments.some((existing) => existing.startSeq === startSeq)) return false;
      segments.push(
        storedSegment(segment, { title: data.title, createdAt: new Date().toISOString() }),
      );
      return true;
    },
    async clearSegment({ startSeq, startedBy }) {
      // 读与改之间没有 await：与 SQLite 的单条 UPDATE 一样是一次原子的写入
      const current = currentOf(segments);
      if (!current || current.startSeq !== startSeq) return false;
      if (rows.some((row) => row.seq >= startSeq)) return false;
      segments[segments.indexOf(current)] = storedSegment(
        { startSeq, startReason: 'clear', startedBy },
        { title: data.title, createdAt: new Date().toISOString() },
      );
      return true;
    },
    async recordCall(call) {
      calls.push(structuredClone(call));
    },
    async calls() {
      return structuredClone(calls);
    },
    async recordToolCall(call) {
      toolCalls.push(structuredClone(call));
    },
    async toolCalls() {
      return structuredClone(toolCalls);
    },
    async memories() {
      return structuredClone(orderedMemories(data));
    },
    async memoryDigest() {
      return structuredClone(digestRow(data)?.memory);
    },
  };
}

/** startSeq 最大的一段；没有段时为 undefined */
function currentOf(segments: StoredSegment[]): StoredSegment | undefined {
  return segments.reduce<StoredSegment | undefined>(
    (a, b) => (a && a.startSeq > b.startSeq ? a : b),
    undefined,
  );
}

/** 新的一段存成的样子：没有的项不写（与 SQLite 读出的形状一致），执行人复制一份，session id 现生成 */
function storedSegment(
  segment: NewSegment,
  { title, createdAt }: { title: string | undefined; createdAt: string },
): StoredSegment {
  return {
    startSeq: segment.startSeq,
    startReason: segment.startReason,
    ...(title === undefined ? {} : { conversationTitle: title }),
    ...('priorSummary' in segment ? { priorSummary: segment.priorSummary } : {}),
    ...('startedBy' in segment ? { startedBy: author(segment.startedBy) } : {}),
    createdAt,
    sessionId: randomUUID(),
  };
}

/** 执行人：只留显示名与（有时的）id */
function author({ id, name }: Author): Author {
  return id === undefined ? { name } : { id, name };
}

function lastRow(rows: Row[]): Row | undefined {
  return rows.reduce<Row | undefined>((a, b) => (a && a.seq > b.seq ? a : b), undefined);
}

/** 最后一条消息的要点，口径同 SQLite 存储：文字按 Unicode 字符截 */
function glance(row: Row, textChars: number): MessageGlance {
  const { message } = row;
  const text = message.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
  const author = message.metadata?.author;
  const event = message.metadata?.event?.type;
  const sticker = message.metadata?.stickers?.[0];
  return structuredClone({
    seq: row.seq,
    createdAt: row.createdAt,
    role: message.role,
    ...(author === undefined ? {} : { author }),
    ...(event === undefined ? {} : { event }),
    text: [...text].slice(0, textChars).join(''),
    files: message.parts.filter((part) => part.type === 'file').length,
    ...(sticker === undefined ? {} : { sticker }),
  });
}

/** 内存里的多个会话，接口与语义同 SQLite 存储，供测试使用 */
export function createMemoryStorage({ newRef = randomRef }: StorageOptions = {}): Storage {
  const conversations = new Map<
    string,
    { platform: string; platformConversationId?: string; data: Data; store: ConversationStore }
  >();
  // 按 id 升序（即建立先后）；id 从 1 起，不重用
  const tasks: Task[] = [];
  let lastTaskId = 0;
  // 留底的 id，全部会话一起从 1 起，不重用（同 SQLite 的 AUTOINCREMENT）
  let lastBackupId = 0;
  // 图片的描述：按图的内容哈希，所有会话共用
  const captions = new Map<string, ImageCaption>();
  // 上传到 Files API 的图：键是账号和内容哈希（中间隔一个换行）
  const uploads = new Map<string, FileUpload>();
  const uploadKey = (account: string, hash: string) => `${account}\n${hash}`;
  const findTask = (id: number) => tasks.find((task) => task.id === id);
  /** 会话的数据；会话不存在时抛错 */
  const dataOf = (conversationId: string): Data => {
    const conversation = conversations.get(conversationId);
    if (!conversation) throw new Error(`会话 ${conversationId} 不存在`);
    return conversation.data;
  };
  /** 按编号找一条：digest 为 false 只找普通的，为 true 只找往事 */
  const findMemory = (data: Data, ref: string, digest = false) =>
    data.memories.find((row) => row.memory.ref === ref && !!row.memory.digest === digest);
  /** 编号有没有被这个会话的记忆（普通的、往事都算）占着 */
  const refTaken = (data: Data, ref: string) => data.memories.some((row) => row.memory.ref === ref);
  /** 这个会话的记忆和留底里都没用过的新编号 */
  const freshRef = (data: Data) =>
    pickRef(
      () => newRef('memory'),
      (candidate) =>
        refTaken(data, candidate) || data.backups.some((backup) => backup.memory.ref === candidate),
    );
  // 上一次定时合并记忆的时间
  let lastMerge: string | undefined;
  const putMemory = (data: Data, memory: Memory) => {
    data.memories.push({ memory: structuredClone(memory), order: ++memoryCounter });
  };
  const backUp = (
    data: Data,
    kind: MemoryBackup['kind'],
    memory: Memory,
    changedAt: string,
    changedBy: MemoryActor,
  ) => {
    data.backups.push({
      id: ++lastBackupId,
      kind,
      changedAt,
      changedBy,
      memory: structuredClone(memory),
    });
  };
  /** 进行中、有下次到点的任务 */
  const scheduled = () =>
    tasks.filter(
      (task): task is Task & { nextDueAt: string } =>
        task.status === 'active' && task.nextDueAt !== undefined,
    );

  const overviewOf = (id: string, textChars: number): ConversationOverview | undefined => {
    const conversation = conversations.get(id);
    if (!conversation) return undefined;
    const { platform, platformConversationId, data } = conversation;
    const last = lastRow(data.rows);
    return {
      id,
      platform,
      platformConversationId,
      title: data.title,
      createdAt: data.createdAt,
      messages: data.rows.length,
      segments: Math.max(1, data.segments.length),
      ...(last === undefined ? {} : { last: glance(last, textChars) }),
    };
  };

  return {
    async createConversation({ platform, platformConversationId, title }) {
      const duplicate = [...conversations.values()].some(
        (c) =>
          platformConversationId !== undefined &&
          c.platform === platform &&
          c.platformConversationId === platformConversationId,
      );
      if (duplicate) throw new Error(`平台会话 ${platform}/${platformConversationId} 已存在`);
      const id = generateId();
      const data = newData(title);
      conversations.set(id, { platform, platformConversationId, data, store: memoryStore(data) });
      return id;
    },
    async openConversation(id) {
      const conversation = conversations.get(id);
      if (!conversation) throw new Error(`会话 ${id} 不存在`);
      return conversation.store;
    },
    async findConversation(platform, platformConversationId) {
      for (const [id, conversation] of conversations) {
        if (
          conversation.platform === platform &&
          conversation.platformConversationId === platformConversationId
        ) {
          return { id, platformConversationId, title: conversation.data.title };
        }
      }
      return undefined;
    },
    async listConversations(platform) {
      return [...conversations]
        .filter(([, conversation]) => conversation.platform === platform)
        .map(([id, { platformConversationId, data }]) => ({
          id,
          platformConversationId,
          title: data.title,
        }));
    },
    async latestSpeaker(platform, query) {
      const username = 'username' in query ? speakerUsername(query.username) : undefined;
      if (username === '') return undefined;
      let latest: Row | undefined;
      for (const conversation of conversations.values()) {
        if (conversation.platform !== platform) continue;
        for (const row of conversation.data.rows) {
          const author = row.message.metadata?.author;
          if (author?.id === undefined || row.message.role !== 'user') continue;
          if (
            'id' in query
              ? author.id !== query.id
              : author.username === undefined || speakerUsername(author.username) !== username
          ) {
            continue;
          }
          // 按写入的先后，同 SQLite 的 rowid
          if (!latest || row.addedAt > latest.addedAt) latest = row;
        }
      }
      return latest && speakerOf(JSON.stringify(latest.message.metadata!.author));
    },
    async updateTitle(id, title) {
      const conversation = conversations.get(id);
      if (!conversation) throw new Error(`会话 ${id} 不存在`);
      conversation.data.title = title;
    },
    async overviews({ textChars = defaultTextChars } = {}) {
      return [...conversations.keys()].map((id) => overviewOf(id, textChars)!);
    },
    async overview(id, { textChars = defaultTextChars } = {}) {
      return overviewOf(id, textChars);
    },
    async callSummary(since) {
      const summary: ModelCallSummary = {
        replies: 0,
        failedReplies: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        tokensByPurpose: emptyTokensByPurpose(),
        repliesByConversation: [],
        replyStarts: [],
        tokensByStart: [],
      };
      const byStart = new Map<string, ModelCallSummary['tokensByStart'][number]>();
      const timing: ReplyTimingTotals = {
        replies: 0,
        totalMs: 0,
        maxMs: 0,
        firstOutputReplies: 0,
        firstOutputTotalMs: 0,
      };
      // Map 按插入顺序遍历，即会话建立先后
      for (const [conversationId, { data }] of conversations) {
        let replies = 0;
        for (const call of data.calls) {
          if (call.startedAt < since) continue;
          if (call.purpose === 'reply' && call.outcome === 'completed') {
            replies++;
            summary.replyStarts.push(call.startedAt);
            timing.replies++;
            timing.totalMs += call.durationMs;
            timing.maxMs = Math.max(timing.maxMs, call.durationMs);
            if (call.firstOutputMs !== undefined) {
              timing.firstOutputReplies++;
              timing.firstOutputTotalMs += call.firstOutputMs;
            }
          }
          if (call.purpose === 'reply' && call.outcome === 'failed') summary.failedReplies++;
          const byPurpose = summary.tokensByPurpose[call.purpose];
          const { startedAt } = call;
          const atStart = byStart.get(startedAt) ?? {
            startedAt,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
          };
          byStart.set(startedAt, atStart);
          for (const totals of [summary, byPurpose, atStart]) {
            totals.inputTokens += call.inputTokens ?? 0;
            totals.cacheReadTokens += call.cacheReadTokens ?? 0;
            totals.outputTokens += call.outputTokens ?? 0;
          }
        }
        summary.replies += replies;
        if (replies > 0) {
          summary.repliesByConversation.push({ conversationId, title: data.title, replies });
        }
      }
      // 稳定排序：同样多时保持建立先后
      summary.repliesByConversation.sort((a, b) => b.replies - a.replies);
      // 按字面排，和 SQLite 的 ORDER BY started_at 一样（ISO 的写法相同，字面的先后就是时间的先后）
      summary.replyStarts.sort();
      // 同样按字面排；开始时刻各不相同，没有并列的
      summary.tokensByStart = [...byStart.values()].sort((a, b) =>
        a.startedAt < b.startedAt ? -1 : 1,
      );
      const replyTiming = replyTimingOf(timing);
      if (replyTiming) summary.replyTiming = replyTiming;
      return summary;
    },
    async toolCallTotals(since) {
      const totals = new Map<string, ToolCallTotals>();
      for (const { data } of conversations.values()) {
        for (const call of data.toolCalls) {
          if (call.startedAt < since) continue;
          const entry = totals.get(call.tool) ?? { tool: call.tool, total: 0, failed: 0 };
          entry.total++;
          if (call.outcome !== 'completed') entry.failed++;
          totals.set(call.tool, entry);
        }
      }
      // 按工具名的字面排，和 SQLite 的 ORDER BY tool 一样
      return [...totals.values()].sort((a, b) => (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0));
    },
    async lastReply() {
      let latest: { conversationId: string; call: ModelCall; endedMs: number } | undefined;
      for (const [conversationId, { data }] of conversations) {
        for (const call of data.calls) {
          if (call.purpose !== 'reply' || call.outcome !== 'completed') continue;
          // 按结束时间；同一时刻的取后写入的（会话之间按建立先后，与 SQLite 按行号近似）
          const endedMs = Date.parse(call.startedAt) + call.durationMs;
          if (!latest || endedMs >= latest.endedMs) latest = { conversationId, call, endedMs };
        }
      }
      if (!latest) return undefined;
      const { conversationId, call, endedMs } = latest;
      return { conversationId, replyId: call.replyId, endedAt: new Date(endedMs).toISOString() };
    },
    async createTask({ conversationId, action, schedule, source, plugin, nextDueAt, createdAt }) {
      if (!conversations.has(conversationId)) throw new Error(`会话 ${conversationId} 不存在`);
      // 与 SQLite 一样：时间先换成同一种写法，schedule 经过一次 JSON；都合法了才生成编号
      const normalized = {
        schedule: normalizeSchedule(schedule),
        ...(nextDueAt === undefined ? {} : { nextDueAt: isoTime(nextDueAt) }),
        createdAt: isoTime(createdAt ?? new Date().toISOString()),
      };
      const task: Task = {
        id: lastTaskId + 1,
        // 编号全库不重复；新建的任务没有旧编号
        ref: pickRef(
          () => newRef('task'),
          (candidate) => tasks.some((existing) => existing.ref === candidate),
        ),
        conversationId,
        action,
        source: taskSource(source),
        ...(plugin === undefined ? {} : { plugin }),
        status: 'active',
        dueCount: 0,
        ...normalized,
      };
      lastTaskId = task.id;
      tasks.push(task);
      return structuredClone(task);
    },
    async getTask(id) {
      const task = findTask(id);
      return task && structuredClone(task);
    },
    async getTaskByRef(ref) {
      const task = tasks.find((existing) => existing.ref === ref);
      return task && structuredClone(task);
    },
    async listTasks(filter = {}) {
      const { endedSince } = filter;
      const normalized = {
        ...filter,
        ...(endedSince === undefined ? {} : { endedSince: isoTime(endedSince) }),
      };
      return structuredClone(tasks.filter((task) => matchesTask(task, normalized)));
    },
    async updateTask(id, changes) {
      // 先换好写法：时间不合法时抛错，任务不变
      const { action, schedule, status, dueCount, ...times } = normalizeChanges(changes);
      const task = findTask(id);
      if (!task) throw new Error(`任务 ${id} 不存在`);
      if (action !== undefined) task.action = action;
      if (schedule !== undefined) task.schedule = schedule;
      if (status !== undefined) task.status = status;
      if (dueCount !== undefined) task.dueCount = dueCount;
      for (const key of ['nextDueAt', 'lastDueAt', 'endedAt'] as const) {
        const value = times[key];
        if (value === null) delete task[key];
        else if (value !== undefined) task[key] = value;
      }
      return structuredClone(task);
    },
    async dueTasks(at) {
      const time = isoTime(at);
      return structuredClone(
        scheduled()
          .filter((task) => task.nextDueAt <= time)
          // sort 是稳定的：同一时刻保持建立先后
          .sort((a, b) => (a.nextDueAt < b.nextDueAt ? -1 : a.nextDueAt > b.nextDueAt ? 1 : 0)),
      );
    },
    async nextDueAt() {
      return scheduled().reduce<string | undefined>(
        (earliest, task) =>
          earliest === undefined || task.nextDueAt < earliest ? task.nextDueAt : earliest,
        undefined,
      );
    },
    // 记忆与留底：每个方法里读与改之间没有 await，与 SQLite 的事务一样是一次原子的写入
    async listMemories(conversationId) {
      return structuredClone(orderedMemories(dataOf(conversationId)));
    },
    async countMemories(conversationId) {
      return orderedMemories(dataOf(conversationId)).length;
    },
    async memoryDigest(conversationId) {
      return structuredClone(digestRow(dataOf(conversationId))?.memory);
    },
    async addMemory({ conversationId, content, by, at }) {
      const data = dataOf(conversationId);
      const time = isoTime(at ?? new Date().toISOString());
      // 这个会话的记忆和留底里都没用过的才用
      const ref = freshRef(data);
      const added: Memory = {
        ref,
        content,
        createdAt: time,
        updatedAt: time,
        createdBy: by,
        updatedBy: by,
      };
      putMemory(data, added);
      return structuredClone(added);
    },
    async updateMemory({ conversationId, ref, content, by, digest = false, backup = false, at }) {
      const data = dataOf(conversationId);
      const time = isoTime(at ?? new Date().toISOString());
      const row = findMemory(data, ref, digest);
      if (!row) return undefined;
      if (backup) backUp(data, 'update', row.memory, time, by);
      row.memory = { ...row.memory, content, updatedAt: time, updatedBy: by };
      return structuredClone(row.memory);
    },
    async deleteMemories({ conversationId, refs, by, digest = false, backup = false, at }) {
      const data = dataOf(conversationId);
      const time = isoTime(at ?? new Date().toISOString());
      const wanted = new Set(refs);
      const pool = digest
        ? [digestRow(data)?.memory].filter((memory) => memory !== undefined)
        : orderedMemories(data);
      const found = pool.filter((memory) => wanted.has(memory.ref));
      if (found.length < wanted.size) {
        const present = new Set(found.map((memory) => memory.ref));
        return { missing: [...wanted].filter((ref) => !present.has(ref)) };
      }
      for (const memory of found) {
        if (backup) backUp(data, 'delete', memory, time, by);
      }
      data.memories = data.memories.filter((row) => !wanted.has(row.memory.ref));
      return { deleted: structuredClone(found) };
    },
    async clearMemories(conversationId) {
      const data = dataOf(conversationId);
      const digest = digestRow(data)?.memory;
      const all = [...orderedMemories(data), ...(digest ? [digest] : [])];
      data.memories = [];
      return structuredClone(all);
    },
    async putBackMemories(conversationId, memories) {
      const data = dataOf(conversationId);
      // 先换好写法：时间不合法时抛错，什么都不放回
      const items = memories.map(normalizeMemory);
      const restored: Memory[] = [];
      const taken: string[] = [];
      for (const item of items) {
        if (refTaken(data, item.ref) || (item.digest && digestRow(data))) {
          taken.push(item.ref);
          continue;
        }
        putMemory(data, item);
        restored.push(item);
      }
      return { restored: structuredClone(restored), taken };
    },
    async listMemoryBackups(conversationId, { since } = {}) {
      const data = dataOf(conversationId);
      const from = since === undefined ? undefined : isoTime(since);
      return structuredClone(
        data.backups
          .filter((backup) => from === undefined || backup.changedAt >= from)
          // 由新到旧，同一时刻后写的（id 大的）在前
          .sort((a, b) =>
            a.changedAt > b.changedAt ? -1 : a.changedAt < b.changedAt ? 1 : b.id - a.id,
          ),
      );
    },
    async restoreMemoryBackup(conversationId, backupId) {
      const data = dataOf(conversationId);
      const backup = data.backups.find((item) => item.id === backupId);
      if (!backup) return { failed: 'backup-missing' };
      const saved = backup.memory;
      const digest = !!saved.digest;
      const current = findMemory(data, saved.ref, digest);
      if (backup.kind === 'delete') {
        if (refTaken(data, saved.ref) || (digest && digestRow(data)))
          return { failed: 'ref-taken' };
        putMemory(data, saved);
      } else {
        if (!current) return { failed: 'memory-missing' };
        current.memory = {
          ...current.memory,
          content: saved.content,
          updatedAt: saved.updatedAt,
          updatedBy: saved.updatedBy,
        };
      }
      data.backups = data.backups.filter((item) => item.id !== backupId);
      return { restored: structuredClone(findMemory(data, saved.ref, digest)!.memory) };
    },
    async mergeMemories({ conversationId, digest, updates, deletes, expected, by, at }) {
      const data = dataOf(conversationId);
      const time = isoTime(at ?? new Date().toISOString());
      const snapshot = new Map(expected.memories.map((item) => [item.ref, item]));
      const touched = [...updates.map((item) => item.ref), ...deletes];
      for (const ref of touched) {
        if (!snapshot.has(ref)) throw new Error(`合并记忆：#${ref} 不在快照里`);
      }
      // 写之前核对：要动的记忆和往事此刻的样子和快照里的一样（读与改之间没有 await，同 SQLite 的事务）
      const currentDigest = digestRow(data);
      if (!sameMemory(currentDigest?.memory, expected.digest)) return { conflict: true };
      for (const ref of new Set(touched)) {
        if (!sameMemory(findMemory(data, ref)?.memory, snapshot.get(ref)))
          return { conflict: true };
      }
      let mergedDigest: Memory | undefined;
      if (digest !== undefined) {
        if (currentDigest) {
          backUp(data, 'update', currentDigest.memory, time, by);
          currentDigest.memory = {
            ...currentDigest.memory,
            content: digest,
            updatedAt: time,
            updatedBy: by,
          };
          mergedDigest = currentDigest.memory;
        } else {
          mergedDigest = {
            ref: freshRef(data),
            content: digest,
            createdAt: time,
            updatedAt: time,
            createdBy: by,
            updatedBy: by,
            digest: true,
          };
          putMemory(data, mergedDigest);
        }
      }
      const updated = updates.map(({ ref, content }) => {
        const row = findMemory(data, ref)!;
        backUp(data, 'update', row.memory, time, by);
        row.memory = { ...row.memory, content, updatedAt: time, updatedBy: by };
        return row.memory;
      });
      const deleted = [...new Set(deletes)].map((ref) => {
        const row = findMemory(data, ref)!;
        backUp(data, 'delete', row.memory, time, by);
        data.memories = data.memories.filter((item) => item !== row);
        return row.memory;
      });
      return structuredClone({
        merged: { ...(mergedDigest ? { digest: mergedDigest } : {}), updated, deleted },
      });
    },
    async lastScheduledMerge() {
      return lastMerge;
    },
    async setLastScheduledMerge(at) {
      lastMerge = isoTime(at);
    },
    async pruneMemoryBackups(before) {
      const time = isoTime(before);
      let pruned = 0;
      for (const { data } of conversations.values()) {
        const kept = data.backups.filter((backup) => backup.changedAt >= time);
        pruned += data.backups.length - kept.length;
        data.backups = kept;
      }
      return pruned;
    },
    async imageCaptions(hashes) {
      return [...new Set(hashes)].flatMap((hash) => {
        const caption = captions.get(hash);
        return caption ? [structuredClone(caption)] : [];
      });
    },
    async putImageCaption(caption) {
      const updatedAt = isoTime(caption.updatedAt);
      // 种类以第一次写的为准（同 SQLite 的 ON CONFLICT 不改 kind）；没有的项不写
      const { text, model } = caption;
      captions.set(caption.hash, {
        hash: caption.hash,
        kind: captions.get(caption.hash)?.kind ?? caption.kind,
        status: caption.status,
        ...(text === undefined ? {} : { text }),
        failures: caption.failures,
        ...(model === undefined ? {} : { model }),
        updatedAt,
      });
    },
    async fileUpload(account, hash) {
      const upload = uploads.get(uploadKey(account, hash));
      return upload && { ...upload };
    },
    async putFileUpload(upload) {
      const expiresAt = isoTime(upload.expiresAt);
      uploads.set(uploadKey(upload.account, upload.hash), {
        account: upload.account,
        hash: upload.hash,
        fileId: upload.fileId,
        expiresAt,
      });
    },
    async deleteFileUploads(account, fileIds) {
      const ids = new Set(fileIds);
      for (const [key, upload] of uploads) {
        if (upload.account === account && ids.has(upload.fileId)) uploads.delete(key);
      }
    },
    close() {},
  };
}
