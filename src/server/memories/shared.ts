import type {
  Logger,
  MemoryJoin,
  MemoryJoinCounts,
  Storage,
  StorageOptions,
  StoredConversation,
} from '../../core/index.js';
import type { Settings } from '../settings/settings.js';
import type {
  GroupMemory,
  MemorySharingJoinRequest,
  MemorySharingPlace,
  MemorySharingPreview,
  MemorySharingResponse,
} from '../types.js';
import { memoriesFromGroups, type GroupSource } from './from-groups.js';
import type { MemoryQueue } from './queue.js';
import { backupDays } from './rules.js';
import type { UndoTokens } from './undo.js';

// 几个会话的记忆合并成一份（ADR-0042）：owner 的 Telegram 私聊、全部网页会话、全部 CLI 会话。怎么合、怎么撤销在核心的
// 存储（storage/memory-joins.ts），这里管：哪些会话算（平台的判断只在这里）、和别的操作排队、换成给面板看的数、日志、
// owner 变了怎么办、启动时自动合并。「合并往事」（merge.ts）是把久远的记忆并进往事，和这里不是一回事

/**
 * 设置里的 owner 认成用户 id：正整数，不然当作没有填写。Telegram 的群和频道的 id 是负的，私聊的 id 就是对方的用户 id：
 * 填错成群的 id 时不能把那个群当成 owner 的私聊
 */
export function ownerId(owner: string | undefined): string | undefined {
  return owner !== undefined && /^[1-9]\d*$/.test(owner) ? owner : undefined;
}

/** 一个会话在哪里：平台，和平台里的会话 id（网页、CLI 会话没有） */
export type ConversationPlace = Pick<StoredConversation, 'platform' | 'platformConversationId'>;

/**
 * 是不是 owner 自己的会话：网页、CLI 会话都是；Telegram 的只有他的私聊。群聊、别人的私聊、别的平台不是。owner 是设置里的
 * 原文（见 ownerId）。合并记忆（memorySharing）、告诉她位置（location/service.ts）都照它
 */
export function isOwnConversation(
  { platform, platformConversationId }: ConversationPlace,
  owner: string | undefined,
): boolean {
  if (platform === 'web' || platform === 'cli') return true;
  const id = ownerId(owner);
  return platform === 'telegram' && id !== undefined && id === platformConversationId;
}

/**
 * 一个会话该不该用合并后的那份（给存储的 sharesMemory）：此刻 owner 自己的会话（见 isOwnConversation），其中 Telegram 的
 * 还要是合并时的 owner 的私聊。ownerNow 取此刻设置里的 owner
 */
export function memorySharing(
  ownerNow: () => string | undefined,
): NonNullable<StorageOptions['sharesMemory']> {
  return (place, owner) => isOwnConversation(place, owner) && isOwnConversation(place, ownerNow());
}

type Outcome<Reason> = { ok: true } | { ok: false; reason: Reason };

export type SharedMemories = {
  /** 先算一遍：现在合并会是什么数，不写库；没有要合并的时为 undefined */
  preview(): Promise<MemorySharingPreview | undefined>;
  /**
   * 面板上点的合并（一个事务）。owner 是用户在确认框里核对过的，没有填写时为 null。不成时什么都不做：changed 此刻设置里的
   * 已经不是他，joined 没有要合并的。出错时抛出，什么都没变
   */
  join(confirmed: MemorySharingJoinRequest): Promise<Outcome<'joined' | 'changed'>>;
  /** 从来没有合并过时合并一次，不用核对；合并过的，撤销了也不再合并。出错时同上 */
  joinFirst(): Promise<void>;
  /**
   * 撤销最近的、没有撤过的那一次（一个事务），id 是用户要撤的那一次。不成时什么都不做：none 没有能撤的，changed 最近的
   * 已经不是它，expired 已满 backupDays 天。出错时抛出，什么都没变
   */
  undo(id: number): Promise<Outcome<'none' | 'changed' | 'expired'>>;
  /** 给面板看的状态。blocked 只看有没有要合并的，总开关由接口看 */
  state(): Promise<MemorySharingResponse>;
  /** 照此刻设置里的 owner 对一遍：不再是 owner 的人的私聊改用自己的那份 */
  ownerChanged(): Promise<void>;
  /**
   * 群聊的记忆里和 owner 有关的几条（见 from-groups.ts），附在合并后的那份后面，每次现取。他的私聊没有算在合并后的那份里
   * 时（和 state 里 owner 的 joined 同一个判断）没有。读不出来时抛出，给面板看的经 forPanel 取
   */
  fromGroups(): Promise<GroupMemory[]>;
};

const dayMs = 86_400_000;

export function createSharedMemories({
  storage,
  queue,
  undoTokens,
  owner,
  groups,
  logger,
  now,
}: {
  storage: GroupSource &
    Pick<
      Storage,
      | 'memoryJoins'
      | 'previewMemoryJoin'
      | 'joinMemories'
      | 'undoMemoryJoin'
      | 'leaveSharedMemory'
      | 'overview'
    >;
  queue: Pick<MemoryQueue, 'alone'>;
  undoTokens: Pick<UndoTokens, 'revokeShared'>;
  owner: () => string | undefined;
  /** 此刻设置里允许的群（chat id） */
  groups: () => readonly string[];
  logger: Logger;
  now: () => Date;
}): SharedMemories {
  /** 改用自己的那份的会话，记一行日志（只有几个） */
  const leave = async () => {
    const left = await storage.leaveSharedMemory();
    if (left.length > 0) logger.info({ conversations: left.length }, 'memory.sharing_left');
  };

  /** 合并一次，没有要合并的时为 false；要独占着做 */
  const joinNow = async (by: MemoryJoin['by'], userId: string | undefined) => {
    await leave();
    const joined = await storage.joinMemories({ owner: userId, by, at: now().toISOString() });
    if (!joined) return false;
    const { places, ...counts } = summaryOf(joined);
    logger.info(
      {
        by,
        ...Object.fromEntries(
          places.map(({ place, conversations, memories }) => [place, { conversations, memories }]),
        ),
        ...counts,
      },
      'memory.joined',
    );
    return true;
  };

  /** 没有撤销的每一次合并，最近的在最后 */
  const activeJoins = async () =>
    (await storage.memoryJoins()).filter((join) => join.undoneAt === undefined);

  /** 一个用户的私聊；还没有时为 undefined */
  const chatOf = async (userId: string) => {
    const found = await storage.findConversation('telegram', userId);
    return found && (await storage.overview(found.id, { textChars: 0 }));
  };

  /** 此刻设置里的 owner，和他的私聊在不在用合并后的那份。joins 是没有撤销的每一次合并 */
  const ownerState = async (
    joins: readonly MemoryJoin[],
  ): Promise<MemorySharingResponse['owner']> => {
    const userId = ownerId(owner());
    if (userId === undefined) return undefined;
    const chat = await chatOf(userId);
    const joined = chat ? chat.sharedMemory === true : joins.at(-1)?.owner === userId;
    return {
      userId,
      ...(chat?.title === undefined ? {} : { title: chat.title }),
      joined,
      ...(!joined && joins.some((join) => join.owner !== undefined) ? { replaced: true } : {}),
    };
  };

  return {
    async preview() {
      const userId = ownerId(owner());
      const counts = await storage.previewMemoryJoin(userId);
      if (!counts) return undefined;
      if (userId === undefined) return summaryOf(counts);
      const chat = await chatOf(userId);
      const title = chat?.title;
      const related = await forPanel(logger, () =>
        memoriesFromGroups(storage, groups(), { userId, title }),
      );
      return {
        ...summaryOf(counts),
        owner: { userId, ...(title === undefined ? {} : { title }), chat: chat !== undefined },
        ...(related.length > 0
          ? {
              fromGroups: {
                groups: new Set(related.map(({ conversationId }) => conversationId)).size,
                memories: related.length,
              },
            }
          : {}),
      };
    },

    join: ({ owner: confirmed }) =>
      queue.alone(async () => {
        // 核对和合并用同一个 owner。核对的是人，不是有没有私聊：还没有私聊的，以后建好了也用这一份
        const userId = ownerId(owner());
        if ((userId ?? null) !== confirmed) return { ok: false, reason: 'changed' };
        return (await joinNow('panel', userId)) ? { ok: true } : { ok: false, reason: 'joined' };
      }),

    joinFirst: () =>
      queue.alone(async () => {
        if ((await storage.memoryJoins()).length === 0) {
          await joinNow('auto', ownerId(owner()));
        }
      }),

    undo: (id) =>
      queue.alone(async () => {
        const latest = (await activeJoins()).at(-1);
        if (latest && latest.id !== id) return { ok: false, reason: 'changed' };
        const at = now();
        const result = await storage.undoMemoryJoin({
          since: new Date(at.getTime() - backupDays * dayMs + 1).toISOString(),
          at: at.toISOString(),
        });
        if ('failed' in result) return { ok: false, reason: result.failed };
        undoTokens.revokeShared();
        logger.info({ joinedAt: result.undone.at }, 'memory.join_undone');
        return { ok: true };
      }),

    async state() {
      const joins = await activeJoins();
      const current = await ownerState(joins);
      const joinable = (await storage.previewMemoryJoin(ownerId(owner()))) !== undefined;
      const last = joins.at(-1);
      // 每一处取最近的那一次的；私聊只有还在用的那一个
      const every = joins
        .flatMap((join) => summaryOf(join).places)
        .filter(
          (at) => at.place !== 'private' || (current?.joined && at.userId === current.userId),
        );
      const places = (['private', 'web', 'cli'] as const).flatMap(
        (place) => every.findLast((at) => at.place === place) ?? [],
      );
      const until = last ? Date.parse(last.at) + backupDays * dayMs : 0;
      // 合并过两次、原来的私聊不再使用时，表里的条数加不出合计，就不给
      const sum = places.reduce((n, { memories }) => n + memories, 0);
      const adds = joins.length === 1 && sum === joins[0]!.total + joins[0]!.duplicates;
      return {
        ...(last
          ? {
              joined: {
                at: last.at,
                places,
                ...(adds ? { duplicates: last.duplicates, total: last.total } : {}),
                ...(now().getTime() < until
                  ? {
                      undo: {
                        id: last.id,
                        until: new Date(until).toISOString(),
                        ...(joins.length > 1 ? { private: true } : {}),
                      },
                    }
                  : {}),
              },
            }
          : {}),
        ...(current ? { owner: current } : {}),
        ...(joinable ? {} : { blocked: 'joined' }),
      };
    },

    ownerChanged: () => queue.alone(leave),

    async fromGroups() {
      const current = await ownerState(await activeJoins());
      return current?.joined ? memoriesFromGroups(storage, groups(), current) : [];
    },
  };
}

/** 面板的列表、先算的结果里来自群聊的几条：读不出来时当作没有，记一行（不记内容），别的照给 */
export async function forPanel(
  logger: Logger,
  read: () => Promise<GroupMemory[]>,
): Promise<GroupMemory[]> {
  try {
    return await read();
  } catch (error) {
    logger.warn({ error: errorText(error) }, 'memory.from_groups_failed');
    return [];
  }
}

/** 参加的会话按在哪一处归拢 */
function summaryOf({
  conversations,
  existing,
  duplicates,
  total,
}: MemoryJoinCounts): Omit<MemorySharingPreview, 'owner'> {
  const places = (['private', 'web', 'cli'] as const).flatMap((place): MemorySharingPlace[] => {
    const here = conversations.filter(
      ({ platform }) => (platform === 'telegram' ? 'private' : platform) === place,
    );
    const [first] = here;
    if (!first) return [];
    const counts = {
      conversations: here.length,
      memories: here.reduce((sum, { memories }) => sum + memories, 0),
    };
    if (place !== 'private') return [{ place, ...counts }];
    const { platformConversationId = '', title } = first;
    return [
      {
        place,
        ...counts,
        userId: platformConversationId,
        ...(title === undefined ? {} : { title }),
      },
    ];
  });
  return { places, existing, duplicates, total };
}

/**
 * 盯着设置里的 owner：清空、换了人时，原来的私聊马上改用自己的那份；开始时先对一遍，核心服务没有运行时改的也算，对完了
 * 才返回。换回原来的人也不自动加入，要再合并一次。出错只记日志，下次启动再对
 */
export async function followMemoryOwner({
  settings,
  shared,
  logger,
}: {
  settings: Pick<Settings, 'subscribe'>;
  shared: Pick<SharedMemories, 'ownerChanged'>;
  logger: Logger;
}): Promise<void> {
  const check = () =>
    shared.ownerChanged().catch((error: unknown) => {
      logger.error({ error: errorText(error) }, 'memory.owner_check_failed');
    });
  settings.subscribe(({ changed, restored }) => {
    if ([...changed, ...restored].includes('LUOLI_TELEGRAM_OWNER')) void check();
  });
  await check();
}

/**
 * 装上以后第一次启动时自动合并（ADR-0042，用户定的：不用点）：从来没有合并过、记忆的总开关开着时，合并一次。出错时什么都
 * 没变，只记日志，照常启动，下次启动再试
 */
export async function joinMemoriesAtStart({
  settings,
  shared,
  logger,
}: {
  settings: Pick<Settings, 'values'>;
  shared: Pick<SharedMemories, 'joinFirst'>;
  logger: Logger;
}): Promise<void> {
  if (!settings.values().LUOLI_MEMORY) return;
  try {
    await shared.joinFirst();
  } catch (error) {
    logger.error({ error: errorText(error) }, 'memory.join_failed');
  }
}

const errorText = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);
