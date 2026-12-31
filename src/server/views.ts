import {
  addTokens,
  fileTypeOfUrl,
  formatRef,
  imageMark,
  imageSize,
  imageMediaTypeOf,
  isStoredToolContent,
  stickerMotionKindOf,
  stickerPlaceholder,
  zeroTokens,
  type ByteRange,
  type CaptionLookup,
  type ConversationOverview,
  type ConversationStore,
  type FileStore,
  type FileType,
  type Message,
  type SpeakerQuery,
  type Storage,
  type StoredMessage,
  type StoredToolContent,
  type Task,
  type ToolCall,
} from '../core/index.js';
import { cut } from './clip.js';
import {
  contentImages,
  isRecord,
  isToolPart,
  toolNameOf,
  trimToolOutput,
  trimToolText,
} from './parts.js';
import { modeText } from './monitors/format.js';
import { describeSchedule, modeOf } from './tasks/schedule.js';
import { createSlots, type Slots } from './slots.js';
import { serverTimeZone } from './time-zone.js';
import { statsHistory } from './stats-history.js';
import { startOfDay, wallHour, wallSlot } from './today.js';
import { noSummaries, type Summarize } from './tool-summary.js';
import { skippedLookup } from './worker/lookups.js';
import { firstWorkerIn } from './worker/texts.js';
import type {
  ApiMessage,
  ApiSegment,
  AvatarsResponse,
  ConversationKind,
  ConversationResponse,
  ConversationRow,
  GroupCard,
  ImageDescription,
  ImageDetail,
  ImageInfo,
  LiveTask,
  MessagePreview,
  MessagesResponse,
  PersonCard,
  StatsHistory,
  TaskBrief,
  TaskMonitor,
  TaskRow,
  TelegramGroup,
  TelegramUser,
  TodaySummary,
  ToolResultInfo,
  WorkerRow,
} from './types.js';
import type { ContactRecord } from './contacts/store.js';
import type { WebState } from './web-state.js';

/** 一次最多取多少条消息；默认取多少条 */
export const maxMessages = 1000;
export const defaultMessages = 200;
/** 预览最多多少个字符 */
const previewChars = 80;
/** 任务列表里，已经结束的任务只列最近这么多天结束的 */
const endedTaskDays = 30;

/**
 * Telegram 给代发的消息填的假用户：匿名管理员（Group）、频道代发（Channel）、频道自动转进讨论群的帖子（Telegram）。
 * 2026-12-05 以前这样的消息记的发言人是它们，以后记的是那个群或频道。它们不是人，不能私聊
 */
const telegramFakeUsers: ReadonlySet<string> = new Set(['1087968824', '136817688', '777000']);

/** 说 worker 的几种事件 */
const workerEvents: ReadonlySet<unknown> = new Set(['worker', 'worker-stopped', 'worker-voided']);

export const fileScheme = 'luoli-file:';

export type Views = ReturnType<typeof createViews>;

// 下面几种由各组件登记（见 slots.ts 的 views）：面板的数据里它们各补上一样

/** 头像从哪来 */
export type AvatarSource = {
  /** 一个对象此刻显示的头像（取文件的地址）；没有时为 undefined */
  src(platform: string, id: string): string | undefined;
  /** 有头像的全部对象：平台 → 平台里的 id → 取文件的地址 */
  all(): AvatarsResponse['avatars'];
};

/** Telegram 白名单外的人和群（ADR-0043）；没有时名单里只有发过言的、有会话的 */
export type ContactSource = {
  /** 记着的人或群，最近的在前。elsewhere 是别处还用得着的 id：发过言的、有会话的 */
  list(kind: ContactRecord['kind'], elsewhere: Iterable<string>): readonly ContactRecord[];
};

/** 任务、worker 的标题（见 gists/service.ts）；没有生成出来的给 undefined */
export type GistSource = {
  taskTitle(task: Pick<Task, 'id' | 'action'>): string | undefined;
  /** 按编号；没有、清理掉了的 worker 为 undefined */
  workerTitle(ref: string): string | undefined;
  /** 触发回复的任务、worker 事件的标题（「此刻」用）；插件的没有 */
  titleOf(task: Pick<LiveTask, 'id' | 'ref' | 'action' | 'event'>): string | undefined;
};

/** 面板上的 worker */
export type WorkerSource = {
  /** 此刻在执行的，连上面板时先给 */
  running(): WorkerRow[];
  /** 一次回复派出的，按是哪次工具调用 */
  ofReply(replyId: string): ReadonlyMap<string, WorkerRow>;
};

/** 监听任务在任务列表里的样子（描述、人话的一行、检查的状态） */
export type MonitorViewSource = {
  /** 不是监听任务时没有 */
  monitorView(task: Task): TaskMonitor | undefined;
};

/**
 * 把核心的读取结果变成接口的样子（类型见 types.ts）：会话列表的行、消息、数据统计、文件。
 * 接口和 SSE 事件都用它，同一种数据只有一种样子
 */
export function createViews({
  storage,
  fileStore,
  webState,
  timeZone = serverTimeZone,
  now = () => new Date(),
  summarize = noSummaries,
  slots = createSlots(),
  redact,
}: {
  storage: Storage;
  fileStore: FileStore;
  webState: Omit<
    WebState,
    'auth' | 'titleTries' | 'finishTitle' | 'missTitle' | 'contacts' | 'forgetAvatars' | 'gists'
  >;
  /** 工具调用给界面看的一句话和显示名（见 tool-summary.ts）；不给时都没有 */
  summarize?: Summarize;
  /** 「今天」按它给的时区算（每次现取），默认核心服务此刻的时区（进程的时区，ADR-0034） */
  timeZone?: () => string;
  /** 测试里换掉 */
  now?: () => Date;
  /** 各组件登记的，每次用到时现取。图片描述的队列给看图层的描述那一块 */
  slots?: Pick<Slots, 'views' | 'captionQueue'>;
  /** 抹掉工具的错误说明里的 key、token（和「此刻」用同一个）；存着的是原文，给出去时才抹 */
  redact: (text: string) => string;
}) {
  // 图片按内容存，同一个地址的内容不会变：宽高读过一次就记下
  const imageInfos = new Map<string, ImageInfo>();

  const { avatars, contacts, gists, workers, monitors } = slots.views;
  const monitorView = (task: Task) => monitors.current()?.monitorView(task);

  /** 一张图此刻的描述（见 imageDescription）；没有描述的队列时没有 */
  async function describe(url: string): Promise<ImageDescription | undefined> {
    const found = (await slots.captionQueue.current()?.lookup([url]))?.get(url);
    return found && imageDescription(found);
  }

  /** 打开会话；不存在时为 undefined（核心只在会话不存在时抛错） */
  async function open(conversationId: string): Promise<ConversationStore | undefined> {
    try {
      return await storage.openConversation(conversationId);
    } catch {
      return undefined;
    }
  }

  async function row(overview: ConversationOverview): Promise<ConversationRow> {
    const kind = kindOf(overview.platform, overview.platformConversationId);
    const readSeq = webState.readSeq(overview.id);
    const last = overview.last;
    // 未读算对方说的：Telegram 里是别人（用户），事件不算；网页会话里是洛璃；CLI 没有未读。
    // 最后一条都没超过已读位置时不用数
    const role =
      kind === 'group' || kind === 'private' ? 'user' : kind === 'web' ? 'assistant' : undefined;
    const unread =
      role !== undefined && last !== undefined && last.seq > readSeq
        ? await (
            await storage.openConversation(overview.id)
          ).count({ after: readSeq, role, excludeEvents: true })
        : 0;
    return {
      id: overview.id,
      platform: overview.platform,
      kind,
      // 网页、CLI 会话的标题在 web.db 里（只给人看，不进 prompt）；核心里的是群名、私聊的名称
      title: webState.title(overview.id) ?? overview.title,
      platformConversationId: overview.platformConversationId,
      createdAt: overview.createdAt,
      lastAt: last?.createdAt ?? overview.createdAt,
      ...(last === undefined
        ? {}
        : { last: { ...preview(last), ...(await eventTitle(overview.id, last)) } }),
      messages: overview.messages,
      segments: overview.segments,
      unread,
      readSeq,
      memories: await storage.countMemories(overview.id),
      ...(overview.sharedMemory ? { sharedMemory: true as const } : {}),
      ...avatarOf(overview),
    };
  }

  /**
   * 会话的头像：按平台和平台会话 id 找（Telegram 群的 chat id 是群自己；私聊的 chat id 就是对方的 user id，
   * 找到的是对方的头像）。网页、CLI 会话没有平台会话 id，没有头像
   */
  function avatarOf(overview: ConversationOverview): { avatar?: string } {
    const id = overview.platformConversationId;
    const src = id === undefined ? undefined : avatars.current()?.src(overview.platform, id);
    return src === undefined ? {} : { avatar: src };
  }

  /** 消息里的图片：地址 → 信息；文件不在了为 null。动态、视频贴纸的缩略图带着原文件（见 stickerMotions） */
  async function images(
    parts: readonly unknown[],
    metadata: unknown,
  ): Promise<ApiMessage['images']> {
    const known = new Map<string, { width?: unknown; height?: unknown } | undefined>();
    for (const part of parts) {
      if (!isRecord(part)) continue;
      if (part.type === 'file' && typeof part.url === 'string' && part.url.startsWith(fileScheme)) {
        known.set(part.url, undefined);
      }
      if (isToolPart(part) && part.state === 'output-available') {
        for (const image of contentImages(part.output)) {
          known.set(image.url, { width: image.width, height: image.height });
        }
      }
    }
    const motions = stickerMotions(metadata);
    const entries = await Promise.all(
      [...known].map(async ([url, size]) => {
        const info = await imageInfo(url, size);
        const motion = info && (await motionInfo(motions.get(url)));
        return [url, motion ? { ...info, motion } : info] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  /** 贴纸的原文件：取它的地址和怎么播；没存到、已经不在时没有 */
  async function motionInfo(url: string | undefined): Promise<ImageInfo['motion']> {
    const kind = url === undefined ? undefined : stickerMotionKindOf(url);
    if (url === undefined || kind === undefined || !(await fileStore.has(url))) return undefined;
    return { src: fileSrc(url), kind };
  }

  async function imageInfo(
    url: string,
    size: { width?: unknown; height?: unknown } | undefined,
  ): Promise<ImageInfo | null> {
    const cached = imageInfos.get(url);
    if (cached) return cached;
    // 只认图片的地址；文件存储里别的类型（她发的文件）不当图片显示
    if (imageMediaTypeOf(url) === undefined) return null;
    let info: ImageInfo;
    if (size) {
      // 工具结果里的图片：宽高存在消息里，只看文件还在不在
      if (!(await fileStore.has(url))) return null;
      info = { src: fileSrc(url), ...definedSize(size) };
    } else {
      const data = await fileStore.read(url);
      if (!data) return null;
      info = { src: fileSrc(url), ...definedSize(imageSize(data) ?? {}) };
    }
    imageInfos.set(url, info);
    return info;
  }

  async function apiMessage(entry: StoredMessage, calls: readonly ToolCall[]): Promise<ApiMessage> {
    // 消息是核心写的，形状本来就对；这里仍不完全信它，一条坏消息不拖垮整批
    const stored: Record<string, unknown> = isRecord(entry.message) ? entry.message : {};
    const parts: unknown[] = Array.isArray(stored.parts) ? stored.parts : [];
    const replyId =
      stored.role === 'assistant' && typeof stored.id === 'string' ? stored.id : undefined;
    const durations =
      replyId === undefined
        ? new Map<string, number>()
        : toolDurations(
            parts,
            calls.filter((call) => call.replyId === replyId),
          );
    const dispatched =
      replyId !== undefined && parts.some((part) => isRecord(part) && isToolPart(part))
        ? workers.current()?.ofReply(replyId)
        : undefined;
    const { parts: trimmed, tools } = trimTools(parts, {
      summarize,
      durations,
      workers: dispatched ?? new Map<string, WorkerRow>(),
      redact,
    });
    const task = stored.role === 'user' ? await eventTask(stored.metadata) : undefined;
    const workerRef = workerEventRef(stored.metadata, parts);
    const workerTitle =
      workerRef === undefined ? undefined : gists.current()?.workerTitle(workerRef);
    return {
      seq: entry.seq,
      id: typeof stored.id === 'string' ? stored.id : '',
      role: stored.role === 'assistant' ? 'assistant' : 'user',
      createdAt: entry.createdAt,
      message: { ...stored, parts: trimmed } as Message,
      tools,
      images: await images(parts, stored.metadata),
      ...(task ? { task } : {}),
      ...(workerRef === undefined ? {} : { workerRef }),
      ...(workerTitle === undefined ? {} : { workerTitle }),
    };
  }

  /** 会话最后一条是事件时，它说的那个任务、第一个 worker 的标题。概览里只有正文的开头，不知道是哪个，所以另取这一条 */
  async function eventTitle(
    conversationId: string,
    last: NonNullable<ConversationOverview['last']>,
  ): Promise<{ title?: string }> {
    const titles = gists.current();
    if (!titles || !last.event || last.event === 'plugin') return {};
    const store = await storage.openConversation(conversationId);
    const [entry] = (await store.page({ before: last.seq + 1, limit: 1 })).entries;
    if (!entry) return {};
    const { metadata, parts } = entry.message;
    const ref = workerEventRef(metadata, parts);
    const title = ref === undefined ? (await eventTask(metadata))?.title : titles.workerTitle(ref);
    return title === undefined ? {} : { title };
  }

  /** worker 的事件说的第一个的编号（带 #）。事件里没有另记，从正文里取（写法见 worker/texts.ts） */
  function workerEventRef(metadata: unknown, parts: readonly unknown[]): string | undefined {
    if (!isRecord(metadata) || !isRecord(metadata.event)) return undefined;
    if (!workerEvents.has(metadata.event.type)) return undefined;
    const [text] = parts.flatMap((part) =>
      isRecord(part) && typeof part.text === 'string' ? [part.text] : [],
    );
    return text === undefined ? undefined : firstWorkerIn(text);
  }

  /** 事件说的那个任务的要点；不是事件、任务不在了时 undefined */
  async function eventTask(metadata: unknown): Promise<TaskBrief | undefined> {
    if (!isRecord(metadata) || !isRecord(metadata.event)) return undefined;
    const { taskId } = metadata.event;
    if (typeof taskId !== 'number') return undefined;
    const task = await storage.getTask(taskId);
    return task && brief(task);
  }

  function brief(task: Task): TaskBrief {
    const title = gists.current()?.taskTitle(task);
    return {
      id: task.id,
      ref: formatRef(task.ref),
      action: task.action,
      ...(title === undefined ? {} : { title }),
      // 监听任务：带服务、接口名称的那一行
      scheduleText: monitorView(task)?.line ?? describeSchedule(task.schedule, now()),
    };
  }

  /** 任务的一行；会话的标题同会话列表 */
  async function taskRow(task: Task, overviews: Map<string, ConversationOverview | undefined>) {
    if (!overviews.has(task.conversationId)) {
      overviews.set(task.conversationId, await storage.overview(task.conversationId));
    }
    const overview = overviews.get(task.conversationId);
    const platform = overview?.platform ?? '';
    const title = webState.title(task.conversationId) ?? overview?.title;
    const { author } = task.source;
    const monitor = monitorView(task);
    const row: TaskRow = {
      ...brief(task),
      conversation: {
        id: task.conversationId,
        platform,
        kind: kindOf(platform, overview?.platformConversationId),
        ...(title === undefined ? {} : { title }),
      },
      schedule: task.schedule,
      status: task.status,
      ...(task.nextDueAt === undefined ? {} : { nextDueAt: task.nextDueAt }),
      // 定时任务自行决定时才写（监听任务的 modeOf 一律是 reply）
      ...(modeOf(task.schedule) === 'decide' ? { modeText: modeText('decide') } : {}),
      ...(task.lastDueAt === undefined ? {} : { lastDueAt: task.lastDueAt }),
      dueCount: task.dueCount,
      requestedBy:
        task.plugin === undefined
          ? { ...(author.id === undefined ? {} : { id: author.id }), name: author.name }
          : { name: `插件 ${task.plugin}` },
      ...(task.plugin === undefined ? {} : { plugin: task.plugin }),
      createdAt: task.createdAt,
      ...(task.endedAt === undefined ? {} : { endedAt: task.endedAt }),
      ...(monitor ? { monitor } : {}),
    };
    return row;
  }

  return {
    /** 全部会话，按最后一条消息的时间倒序（没有消息的按建立时间） */
    async conversations(): Promise<ConversationRow[]> {
      const rows = await Promise.all((await storage.overviews()).map(row));
      return rows.sort((a, b) => (a.lastAt === b.lastAt ? 0 : a.lastAt < b.lastAt ? 1 : -1));
    },

    /** 列表里的一行；会话不存在时为 undefined */
    async row(conversationId: string): Promise<ConversationRow | undefined> {
      const overview = await storage.overview(conversationId);
      return overview && row(overview);
    },

    /** 取到了头像的全部对象：平台 → 平台里的 id → 取文件的地址 */
    avatars(): AvatarsResponse {
      return { avatars: avatars.current()?.all() ?? {} };
    },

    /** 按平台和平台会话 id 找会话，返回列表里的那一行；没有时为 undefined */
    async rowOf(
      platform: string,
      platformConversationId: string,
    ): Promise<ConversationRow | undefined> {
      const found = await storage.findConversation(platform, platformConversationId);
      if (!found) return undefined;
      const overview = await storage.overview(found.id);
      return overview && row(overview);
    },

    /** 有没有这个会话 */
    async hasConversation(conversationId: string): Promise<boolean> {
      return (await storage.overview(conversationId, { textChars: 0 })) !== undefined;
    },

    /** 一个会话此刻有几条记忆（ADR-0019）；会话不存在时存储抛错 */
    memoryCount: (conversationId: string): Promise<number> => storage.countMemories(conversationId),

    /** 一行加全部段；会话不存在时为 undefined */
    async conversation(conversationId: string): Promise<ConversationResponse | undefined> {
      const overview = await storage.overview(conversationId);
      if (!overview) return undefined;
      const store = await storage.openConversation(conversationId);
      return {
        conversation: await row(overview),
        segments: (await store.segments()).map((segment): ApiSegment => ({
          startSeq: segment.startSeq,
          startReason: segment.startReason,
          conversationTitle: segment.conversationTitle,
          priorSummary: segment.priorSummary,
          ...(segment.startedBy === undefined ? {} : { startedBy: segment.startedBy }),
          createdAt: segment.createdAt,
        })),
      };
    },

    /** 序号在 before 之前的最后 limit 条；会话不存在时为 undefined */
    async messages(
      conversationId: string,
      { before, limit }: { before?: number; limit: number },
    ): Promise<MessagesResponse | undefined> {
      const store = await open(conversationId);
      if (!store) return undefined;
      const page = await store.page({ before, limit });
      const calls = await toolCallsFor(store, page.entries);
      return {
        messages: await Promise.all(page.entries.map((entry) => apiMessage(entry, calls))),
        hasMore: page.hasMore,
      };
    },

    /** 一条消息；会话或消息不存在时为 undefined */
    async message(conversationId: string, messageId: string): Promise<ApiMessage | undefined> {
      const store = await open(conversationId);
      const entry = await store?.entry(messageId);
      return entry && apiMessage(entry, await toolCallsFor(store!, [entry]));
    },

    /**
     * 已读位置往前推到 seq（比最后一条大时按最后一条算），返回更新后的那一行；
     * 会话不存在时为 undefined
     */
    async markRead(conversationId: string, seq: number): Promise<ConversationRow | undefined> {
      const overview = await storage.overview(conversationId);
      if (!overview) return undefined;
      webState.advanceRead(conversationId, Math.min(seq, overview.last?.seq ?? 0));
      return row(overview);
    },

    /** 进行中的任务，加上最近 endedTaskDays 天里结束的，按建立先后 */
    async tasks(): Promise<TaskRow[]> {
      const since = new Date(now().getTime() - endedTaskDays * 86_400_000).toISOString();
      const overviews = new Map<string, ConversationOverview | undefined>();
      const rows: TaskRow[] = [];
      for (const task of await storage.listTasks({ endedSince: since })) {
        rows.push(await taskRow(task, overviews));
      }
      return rows;
    },

    /** 一个任务的一行；没有时为 undefined */
    async task(id: number): Promise<TaskRow | undefined> {
      const task = await storage.getTask(id);
      return task && taskRow(task, new Map());
    },

    /** 今天（核心服务此刻的时区）0 点以来的模型调用汇总 */
    async today(): Promise<TodaySummary> {
      const zone = timeZone();
      const { date, since } = startOfDay(now(), zone);
      const summary = await storage.callSummary(since.toISOString());
      const slots = Array.from({ length: 288 }, () => 0);
      for (const start of summary.replyStarts) slots[wallSlot(new Date(start), zone)]! += 1;
      const tokenHours = Array.from({ length: 24 }, zeroTokens);
      for (const { startedAt, ...tokens } of summary.tokensByStart) {
        addTokens(tokenHours[wallHour(new Date(startedAt), zone)]!, tokens);
      }
      return {
        date,
        timeZone: zone,
        since: since.toISOString(),
        replies: summary.replies,
        failedReplies: summary.failedReplies,
        inputTokens: summary.inputTokens,
        cacheReadTokens: summary.cacheReadTokens,
        outputTokens: summary.outputTokens,
        tokensByPurpose: summary.tokensByPurpose,
        ...(summary.replyTiming && { replyTiming: summary.replyTiming }),
        conversations: summary.byConversation.map(({ conversationId, title, ...counts }) => ({
          id: conversationId,
          // 网页、CLI 会话没有核心的标题，用 web.db 里的
          title: title ?? webState.title(conversationId),
          ...counts,
        })),
        slots,
        tokenHours,
        callsBeforeToday: summary.callsBefore,
      };
    },

    /** 今天以前每一天的汇总 */
    statsHistory: (): Promise<StatsHistory> =>
      statsHistory({
        storage,
        titleOf: (id) => webState.title(id),
        timeZone: timeZone(),
        now: now(),
      }),

    /**
     * 文件存储里的一个文件（ADR-0024，各种类型）：类型、大小和按范围读的办法（见 FileStore 的 stream，边读边给）。
     * 名字不是文件存储的格式（哈希加类型表里的扩展名，规矩只在核心）、文件不存在时为 undefined
     */
    async file(name: string): Promise<
      | {
          type: FileType;
          size: number;
          stream: (range?: ByteRange) => Promise<ReadableStream<Uint8Array> | undefined>;
        }
      | undefined
    > {
      const url = fileScheme + name;
      const type = fileTypeOfUrl(url);
      if (!type) return undefined;
      const size = await fileStore.size(url);
      if (size === undefined) return undefined;
      return { type, size, stream: (range) => fileStore.stream(url, range) };
    },

    /**
     * 看图层要的一张图的详情：大小，宽高（同消息里的图片，读文件头），描述（见 imageDescription）。不是图片、文件
     * 不存在时为 undefined
     */
    async imageDetail(name: string): Promise<ImageDetail | undefined> {
      const url = fileScheme + name;
      if (imageMediaTypeOf(url) === undefined) return undefined;
      const bytes = await fileStore.size(url);
      if (bytes === undefined) return undefined;
      const info = await imageInfo(url, undefined);
      if (!info) return undefined;
      const description = await describe(url);
      return {
        bytes,
        ...definedSize(info),
        ...(description ? { description } : {}),
      };
    },

    /** 一张图（文件存储的地址）此刻的描述，见 imageDescription；没有描述的队列时没有 */
    description: describe,

    /**
     * 人的资料卡：按平台里的 id 或用户名，在和这个会话同一个平台的全部会话里找这个人最近一条消息上的名字、用户名
     * （按用户名找时，先找最近一次用这个用户名发言的人，再取他最近的）；here 按这个会话算。会话不存在、这个平台里
     * 找不到这个人时说明是哪一种。例外：按 id 取私聊的对方（id 就是这段私聊在平台里的编号），他在平台里一条消息都
     * 没有时也给一张卡，名字取会话存着的标题（Telegram 的是「与 {显示名} 的私聊」），没有用户名
     */
    async personCard(
      conversationId: string,
      query: SpeakerQuery,
    ): Promise<{ card: PersonCard } | { missing: 'conversation' | 'person' }> {
      const overview = await storage.overview(conversationId, { textChars: 0 });
      if (!overview) return { missing: 'conversation' };
      const { platform } = overview;
      const named = 'username' in query ? await storage.latestSpeaker(platform, query) : undefined;
      const id = 'id' in query ? query.id : named?.id;
      if (id === undefined) return { missing: 'person' };
      const latest = (await storage.latestSpeaker(platform, { id })) ?? named;
      if (!latest) {
        const peer =
          'id' in query &&
          kindOf(platform, overview.platformConversationId) === 'private' &&
          overview.platformConversationId === id;
        return peer
          ? { card: { id, name: overview.title ?? id, here: { messages: 0 } } }
          : { missing: 'person' };
      }
      const store = await storage.openConversation(conversationId);
      const here = await store.speakerActivity(id);
      return {
        card: {
          id,
          name: latest.name,
          ...(latest.username === undefined ? {} : { username: latest.username }),
          here,
        },
      };
    },

    /**
     * 在 Telegram 里发过言的用户，和白名单外私聊过 bot 的，最近的在前。id 当成 chat id 是私聊的才是人，以群、频道的
     * 身份发的不是，早先记成假用户的也不是（telegramFakeUsers）。两样都是的，名字、用户名、时间取新的那一份
     */
    async telegramUsers(): Promise<TelegramUser[]> {
      const speakers = await storage.speakers('telegram');
      const conversations = await storage.listConversations('telegram');
      const users = new Map<string, TelegramUser>();
      for (const speaker of speakers) {
        const { id } = speaker;
        if (kindOf('telegram', id) === 'private' && !telegramFakeUsers.has(id)) {
          users.set(id, speaker);
        }
      }
      const elsewhere = [
        ...speakers.map(({ id }) => id),
        ...conversations.flatMap(({ platformConversationId: id }) => id ?? []),
      ];
      for (const { id, name, username, lastAt } of contacts.current()?.list('person', elsewhere) ??
        []) {
        const speaker = users.get(id);
        const contact = { id, name, ...(username === undefined ? {} : { username }), lastAt };
        users.set(id, {
          ...(speaker && speaker.lastAt >= lastAt ? speaker : contact),
          conversationIds: speaker?.conversationIds ?? [],
          contacted: true,
        });
      }
      return newestFirst([...users.values()]);
    },

    /**
     * bot 在里面的 Telegram 群：有会话的，和收集到的（白名单外、有过动静的），最近有动静的在前。两样都有的，名字和时间
     * 取新的那一份。已经知道 bot 不在里面的不给，有会话的也一样
     */
    async telegramGroups(): Promise<TelegramGroup[]> {
      const groups = new Map<string, TelegramGroup>();
      for (const overview of await storage.overviews({ textChars: 0 })) {
        const id = overview.platformConversationId;
        if (id === undefined || kindOf(overview.platform, id) !== 'group') continue;
        groups.set(id, {
          id,
          name: overview.title ?? id,
          lastAt: overview.last?.createdAt ?? overview.createdAt,
          conversationId: overview.id,
        });
      }
      for (const { id, name, lastAt, gone } of contacts.current()?.list('group', groups.keys()) ??
        []) {
        const known = groups.get(id);
        if (gone) groups.delete(id);
        else if (!known || known.lastAt < lastAt) groups.set(id, { ...known, id, name, lastAt });
      }
      return newestFirst([...groups.values()]);
    },

    /**
     * 群的资料卡：消息条数（同会话列表那一行的条数）、说过话的人数、最早一条消息的时间。不是群、会话不存在时为
     * undefined
     */
    async groupCard(conversationId: string): Promise<GroupCard | undefined> {
      const overview = await storage.overview(conversationId, { textChars: 0 });
      if (!overview || kindOf(overview.platform, overview.platformConversationId) !== 'group') {
        return undefined;
      }
      const store = await storage.openConversation(conversationId);
      const [speakers, first] = await Promise.all([store.speakerCount(), store.first()]);
      return {
        messages: overview.messages,
        speakers,
        ...(first ? { firstAt: first.createdAt } : {}),
      };
    },
  };
}

/**
 * 一张图此刻的描述给面板的样子（看图层的描述那一块、image-description 事件）：
 * - 写好了：原文；写不出、读不了：failed。这两种以后不再写，即使此刻又排进了队列（核心开始写时看到存着的就不写，
 *   不会再有结果），也照存着的说；
 * - 排着、正在写：pending（「描述生成中」）；
 * - 别的（没有记录、失败过还不到 3 次的，此刻又没在排、在写）：不给，看图层不出描述那一块。只有真的在排、在写时才说
 *   「生成中」，免得一直挂着
 */
export function imageDescription({ caption, queued }: CaptionLookup): ImageDescription | undefined {
  if (caption?.status === 'done' && caption.text !== undefined) {
    return { state: 'done', text: caption.text };
  }
  if (caption?.status === 'failed' || caption?.status === 'unreadable') return { state: 'failed' };
  return queued ? { state: 'pending' } : undefined;
}

/** 按最近的时间从新到旧排，时间一样的照原来的先后 */
function newestFirst<T extends { lastAt: string }>(items: T[]): T[] {
  return items.sort((a, b) => (a.lastAt > b.lastAt ? -1 : a.lastAt < b.lastAt ? 1 : 0));
}

/** 种类：Telegram 的群的 chat id 是负数，私聊的是对方的用户 id（正数） */
export function kindOf(
  platform: string,
  platformConversationId: string | undefined,
): ConversationKind {
  if (platform === 'telegram') return platformConversationId?.startsWith('-') ? 'group' : 'private';
  if (platform === 'cli') return 'cli';
  if (platform === 'web') return 'web';
  return 'other';
}

/**
 * 会话列表那一行的预览：去掉首尾空白、截短，换行留着：压成一行由面板做（洛璃的回复先去掉 Markdown 的
 * 符号再压，这里先压平的话列表、引用、表格的符号就分不出来了）。事件只取正文的第一行，空白压成一个空格
 * （监听的事件第二行起是查到的数据、查不到的原因，压成一行会接在第一句后面）。没有文字、只有图片的写「[图片]」，
 * 只有一张贴纸的写「[贴纸 😂]」
 */
function preview(last: NonNullable<ConversationOverview['last']>): MessagePreview {
  const text = last.event
    ? cut(last.text.trim().split(/\r?\n/, 1)[0]!.replace(/\s+/g, ' ').trim(), previewChars)
    : cut(last.text.trim(), previewChars);
  const pictures =
    last.files === 1 && last.sticker ? stickerPlaceholder(last.sticker.emoji) : imageMark;
  return {
    seq: last.seq,
    createdAt: last.createdAt,
    role: last.role === 'assistant' ? 'assistant' : 'user',
    ...(last.role === 'user' && last.author ? { author: last.author.name } : {}),
    ...(last.event ? { event: last.event } : {}),
    text: text === '' && last.files > 0 ? pictures : text,
  };
}

/**
 * 工具结果的文字太长时截短；记下每个结果原来的长度、显示名、给界面看的一句话（用截短之前的结果）、
 * 耗时（durations，按调用 id）、派出的 worker（workers，同样按调用 id）、是不是没有执行。错误说明先抹掉秘密（redact），长度是抹过以后的。
 * 不是对象的段、形状不对的字段原样放过
 */
function trimTools(
  parts: readonly unknown[],
  {
    summarize,
    durations,
    workers,
    redact,
  }: {
    summarize: Summarize;
    durations: ReadonlyMap<string, number>;
    workers: ReadonlyMap<string, WorkerRow>;
    redact: (text: string) => string;
  },
): {
  parts: unknown[];
  tools: Record<string, ToolResultInfo>;
} {
  const tools: Record<string, ToolResultInfo> = {};
  const trimmed = parts.map((part) => {
    if (!isRecord(part) || !isToolPart(part)) return part;
    const id = String(part.toolCallId);
    const name = toolNameOf(part);
    const extra = (output?: unknown) => {
      const summary = summarize(name, part.input, output);
      const title = summarize.title(name);
      const durationMs = durations.get(id);
      const worker = workers.get(id);
      const skipped = skippedLookup(name, output);
      return {
        ...(title !== undefined ? { title } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(worker ? { worker } : {}),
        ...(skipped ? { skipped } : {}),
      };
    };
    if (part.state === 'output-error') {
      // 缺错误说明时按空算
      const errorText = typeof part.errorText === 'string' ? part.errorText : '';
      // 先抹再截：反过来的话，截断处的半个 key 认不出来，会漏出去
      const { text, chars, truncated } = trimToolText(redact(errorText));
      tools[id] = { chars, truncated, ...extra() };
      return text === errorText ? part : { ...part, errorText: text };
    }
    if (part.state !== 'output-available') return part;
    const output = part.output;
    const { text, chars, truncated } = trimToolOutput(output);
    tools[id] = { chars, truncated, ...extra(output) };
    if (!truncated) return part;
    if (!isStoredToolContent(output)) return { ...part, output: text };
    // 只把文字换成截短的；给界面的数据（ui，如发出的文件）和只在当次回复交给模型的部分的描述（transient）
    // 原样留着，和对话接口的流里那一份是同一个样子
    const shortened: StoredToolContent = {
      ...output,
      parts: [{ type: 'text', text }, ...contentImages(output)],
    };
    return { ...part, output: shortened };
  });
  return { parts: trimmed, tools };
}

/**
 * 一条助手消息里每个工具调用的耗时（调用 id → 毫秒），从工具调用表对出来。calls 是这条回复的行。
 * - 表里有调用 id 的行（表结构版本 4 起）按 id 对上；
 * - 以前写的行没有调用 id：按「第几步、工具名」分组，组里按开始时间的先后与消息里的先后一一对上，
 *   同一组里结果不同（成功、出错）的先按结果对。同一毫秒开始、结果又相同的同名调用分不开，可能对反。
 * 对不上的（表里没有、行数不够）不给
 */
export function toolDurations(
  parts: readonly unknown[],
  calls: readonly ToolCall[],
): Map<string, number> {
  const durations = new Map<string, number>();
  if (calls.length === 0) return durations;
  const byId = new Map<string, ToolCall>();
  const groups = new Map<string, ToolCall[]>();
  const unnamed = calls
    .filter((call) => {
      if (call.toolCallId === undefined) return true;
      byId.set(call.toolCallId, call);
      return false;
    })
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));
  for (const call of unnamed) {
    const key = `${call.step}\u0000${call.tool}`;
    groups.set(key, [...(groups.get(key) ?? []), call]);
  }
  let step = 0;
  for (const part of parts) {
    if (!isRecord(part)) continue;
    if (part.type === 'step-start') {
      step++;
      continue;
    }
    if (!isToolPart(part)) continue;
    const id = String(part.toolCallId);
    const named = byId.get(id);
    if (named) {
      durations.set(id, named.durationMs);
      continue;
    }
    const group = groups.get(`${Math.max(step, 1)}\u0000${toolNameOf(part)}`);
    if (!group || group.length === 0) continue;
    const ok = part.state === 'output-available';
    const index = group.findIndex((call) => (call.outcome === 'completed') === ok);
    const [call] = group.splice(index === -1 ? 0 : index, 1);
    durations.set(id, call!.durationMs);
  }
  return durations;
}

/**
 * 这个会话记下的全部工具调用（工具调用表的行，apiMessage 再按回复 id 挑出每条消息自己的）；这些消息里
 * 没有助手的工具调用时不读表
 */
async function toolCallsFor(
  store: ConversationStore,
  entries: readonly StoredMessage[],
): Promise<ToolCall[]> {
  const hasTools = entries.some(
    ({ message }) =>
      isRecord(message) &&
      message.role === 'assistant' &&
      Array.isArray(message.parts) &&
      (message.parts as unknown[]).some((part) => isRecord(part) && isToolPart(part)),
  );
  return hasTools ? store.toolCalls() : [];
}

/** 一条消息记下的贴纸原文件：缩略图的地址 → 原文件的地址（metadata 的 stickers，形状不对的当没有） */
function stickerMotions(metadata: unknown): Map<string, string> {
  const stickers = isRecord(metadata) && Array.isArray(metadata.stickers) ? metadata.stickers : [];
  return new Map(
    stickers.flatMap((sticker: unknown) =>
      isRecord(sticker) && typeof sticker.url === 'string' && typeof sticker.motion === 'string'
        ? [[sticker.url, sticker.motion] as const]
        : [],
    ),
  );
}

/** luoli-file: 地址 → 取图片的路径 /api/files/<文件名> */
export function fileSrc(url: string): string {
  return `/api/files/${url.slice(fileScheme.length)}`;
}

/** 宽高都是数时给出宽高，否则都不给 */
export function definedSize(size: { width?: unknown; height?: unknown }): {
  width?: number;
  height?: number;
} {
  return typeof size.width === 'number' && typeof size.height === 'number'
    ? { width: size.width, height: size.height }
    : {};
}
