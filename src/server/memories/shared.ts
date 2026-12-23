import type {
  Logger,
  MemoryJoin,
  MemoryJoinCounts,
  Storage,
  StorageOptions,
} from '../../core/index.js';
import type { Settings } from '../settings/settings.js';
import type { MemoryQueue } from './queue.js';
import { backupDays } from './rules.js';
import type { UndoTokens } from './undo.js';

// 几个会话的记忆合并成一份（ADR-0042）：owner 的 Telegram 私聊、全部网页会话、全部 CLI 会话。怎么合、怎么撤销在核心的
// 存储（storage/memory-joins.ts），这里管：哪些会话算（平台的判断只在这里）、和别的操作排队、换成给面板看的数、日志、
// owner 变了怎么办。「合并记忆」（merge.ts）是把久远的记忆并进往事，和这里不是一回事

/**
 * 设置里的 owner 认成用户 id：正整数，不然当作没有填写。Telegram 的群和频道的 id 是负的，私聊的 id 就是对方的用户 id：
 * 填错成群的 id 时不能把那个群当成 owner 的私聊
 */
export function ownerId(owner: string | undefined): string | undefined {
  return owner !== undefined && /^[1-9]\d*$/.test(owner) ? owner : undefined;
}

/**
 * 一个会话该不该用合并后的那份（给存储的 sharesMemory）：网页、CLI 会话都用；Telegram 的只有合并时的 owner 的私聊，而且
 * 此刻设置里的 owner 还是这个人。群聊、别人的私聊、别的平台不用。ownerNow 取此刻设置里的 owner
 */
export function memorySharing(
  ownerNow: () => string | undefined,
): NonNullable<StorageOptions['sharesMemory']> {
  return ({ platform, platformConversationId }, owner) => {
    if (platform === 'web' || platform === 'cli') return true;
    if (platform !== 'telegram') return false;
    const id = ownerId(owner);
    return id !== undefined && id === ownerId(ownerNow()) && id === platformConversationId;
  };
}

/** 合并了哪几处：私聊、网页、CLI。没有会话参加的那一处不列 */
export type JoinedPlace =
  | {
      place: 'private';
      conversations: number;
      memories: number;
      /** 对方的用户 id 和此刻的名称 */
      userId: string;
      title?: string;
    }
  | { place: 'web' | 'cli'; conversations: number; memories: number };

/** 一次合并的数，都是合并那一刻的，只数普通记忆：各处加上 existing，减去 duplicates，就是 total */
export type JoinSummary = Omit<MemoryJoinCounts, 'conversations'> & { places: JoinedPlace[] };

export type SharedMemoryState = {
  /** 从来没有合并过；撤销过的算合并过 */
  never: boolean;
  /** 没有撤销的每一次合并，由旧到新；没有合并、都撤销了时是空的 */
  joins: Array<JoinSummary & Pick<MemoryJoin, 'at' | 'by' | 'owner'>>;
  /** 最近一次最晚能撤销到什么时候（ISO）；没有能撤销的时没有 */
  undoUntil?: string;
  /** 现在合并的话有会话要参加，或者 owner 换成了还没合并过的人 */
  joinable: boolean;
};

export type SharedMemories = {
  /** 先算一遍：现在合并会是什么数，不写库；没有要合并的时为 undefined */
  preview(): Promise<JoinSummary | undefined>;
  /** 合并一次（一个事务）：照此刻设置里的 owner；没有要合并的时什么都不做，为 undefined。出错时抛出，什么都没变 */
  join(by: MemoryJoin['by']): Promise<JoinSummary | undefined>;
  /**
   * 撤销最近的、没有撤过的那一次（一个事务）。不成时什么都不做：none 没有能撤的，expired 已满 backupDays 天。出错时
   * 抛出，什么都没变
   */
  undo(): Promise<{ ok: true } | { ok: false; reason: 'none' | 'expired' }>;
  state(): Promise<SharedMemoryState>;
  /** 照此刻设置里的 owner 对一遍：不再是 owner 的人的私聊改用自己的那份 */
  ownerChanged(): Promise<void>;
};

const dayMs = 86_400_000;

export function createSharedMemories({
  storage,
  queue,
  undoTokens,
  owner,
  logger,
  now,
}: {
  storage: Pick<
    Storage,
    'memoryJoins' | 'previewMemoryJoin' | 'joinMemories' | 'undoMemoryJoin' | 'leaveSharedMemory'
  >;
  queue: Pick<MemoryQueue, 'alone'>;
  undoTokens: Pick<UndoTokens, 'revokeShared'>;
  owner: () => string | undefined;
  logger: Logger;
  now: () => Date;
}): SharedMemories {
  /** 改用自己的那份的会话，记一行日志（只有几个） */
  const leave = async () => {
    const left = await storage.leaveSharedMemory();
    if (left.length > 0) logger.info({ conversations: left.length }, 'memory.sharing_left');
  };

  return {
    async preview() {
      const counts = await storage.previewMemoryJoin(ownerId(owner()));
      return counts && summaryOf(counts);
    },

    join: (by) =>
      queue.alone(async () => {
        await leave();
        const joined = await storage.joinMemories({
          owner: ownerId(owner()),
          by,
          at: now().toISOString(),
        });
        if (!joined) return undefined;
        const summary = summaryOf(joined);
        const { places, ...counts } = summary;
        logger.info(
          {
            by,
            ...Object.fromEntries(
              places.map(({ place, conversations, memories }) => [
                place,
                { conversations, memories },
              ]),
            ),
            ...counts,
          },
          'memory.joined',
        );
        return summary;
      }),

    undo: () =>
      queue.alone(async () => {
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
      const all = await storage.memoryJoins();
      const joins = all.filter((join) => join.undoneAt === undefined);
      const last = joins.at(-1);
      const until = last && Date.parse(last.at) + backupDays * dayMs;
      return {
        never: all.length === 0,
        joins: joins.map(({ at, by, owner: joinedOwner, ...counts }) => ({
          at,
          by,
          ...(joinedOwner === undefined ? {} : { owner: joinedOwner }),
          ...summaryOf(counts),
        })),
        ...(until !== undefined && now().getTime() < until
          ? { undoUntil: new Date(until).toISOString() }
          : {}),
        joinable: (await storage.previewMemoryJoin(ownerId(owner()))) !== undefined,
      };
    },

    ownerChanged: () => queue.alone(leave),
  };
}

/** 参加的会话按在哪一处归拢 */
function summaryOf({ conversations, existing, duplicates, total }: MemoryJoinCounts): JoinSummary {
  const places = (['private', 'web', 'cli'] as const).flatMap((place): JoinedPlace[] => {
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
      logger.error(
        { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
        'memory.owner_check_failed',
      );
    });
  settings.subscribe(({ changed, restored }) => {
    if ([...changed, ...restored].includes('LUOLI_TELEGRAM_OWNER')) void check();
  });
  await check();
}
