import type { Logger } from '../../core/index.js';
import type { ContactEvent } from '../../telegram/contacts.js';
import type { Avatars } from '../avatars.js';
import type { ContactRecord, ContactStore } from './store.js';

// 白名单外的人和群（ADR-0043）：Telegram 前端报告见到了谁，这里记下来，面板选人、选群时列出来。只记是谁、什么
// 时候。陌生人能无限发，所以有上限、会过期，写库有间隔。只在开着网页服务时有（web.db 也只在那时打开）

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;

/** 人、群最多记多少个；bot 已经不在里面的群（gone）另算，不占群的 */
const limits = { person: 500, group: 100, gone: 1000 };
/** 这么久没再来的去掉；gone 的不按时间去掉 */
const expiryMs = 90 * dayMs;
/** 同一个对象离上次写库多久才再写：只有时间变了；名字、用户名变了，或者上次没写成 */
const refreshMs = hourMs;
const changedMs = 60_000;
/** 显示名、用户名最多多少个字符 */
const maxNameChars = 128;
/** 取一次名单最多取多少个头像 */
const avatarsPerList = 50;

/** 内存里的一份。saved：除了最近的时间，库里的和 record 一样；triedAt：上次写库的时刻（毫秒，没写成的也算） */
type Entry = { record: ContactRecord; saved: boolean; triedAt: number };

export type Contacts = ReturnType<typeof createContacts>;

/**
 * 内存里有全部的一份，名单从内存里给；库是为了重启以后还在。写库失败只记日志，之后再试（见 changedMs，取名单时也试）
 */
export function createContacts({
  store,
  avatars,
  logger,
  now = () => new Date(),
}: {
  store: ContactStore;
  /** 没有时名单照给，只是不去取头像 */
  avatars: Pick<Avatars, 'request' | 'forget'> | undefined;
  logger: Logger;
  /** 测试里换成假的时钟 */
  now?: () => Date;
}) {
  const entries = new Map<string, Entry>(
    readAll(store).map((record) => [
      record.id,
      { record, saved: true, triedAt: Date.parse(record.lastAt) },
    ]),
  );
  commit(prune());

  /** 记下一件事；这时要写库的返回它的 id */
  function apply(event: ContactEvent): string | undefined {
    const { id } = event;
    const entry = entries.get(id);
    const old = entry?.record;
    if (event.type === 'allowed') {
      // 白名单里的群不另记，只去掉「已被移出」
      if (!old?.gone) return undefined;
      entries.delete(id);
      return id;
    }
    const seen = event.type === 'seen' ? event : undefined;
    const previous =
      seen?.previousId === undefined ? undefined : entries.get(seen.previousId)?.record;
    const username = seen?.username && clean(seen.username);
    const record: ContactRecord = {
      kind: seen?.kind ?? 'group',
      id,
      name: clean(event.name) || id,
      ...(username ? { username } : {}),
      firstAt: earliest(event.at, old?.firstAt, previous?.firstAt),
      lastAt: old && old.lastAt > event.at ? old.lastAt : event.at,
      gone: event.type === 'left',
    };
    const saved =
      entry !== undefined &&
      entry.saved &&
      entry.record.gone === record.gone &&
      entry.record.name === record.name &&
      entry.record.username === record.username &&
      entry.record.firstAt === record.firstAt;
    const triedAt = entry?.triedAt ?? 0;
    entries.set(id, { record, saved, triedAt });
    // 新来的、进出群马上写：bot 离开以后这个群不会再有消息，等不到下一次
    if (old?.gone !== record.gone) return id;
    return now().getTime() - triedAt >= (saved ? refreshMs : changedMs) ? id : undefined;
  }

  /** 去掉超过上限的（最久没来的先去掉），返回去掉的 id */
  function evict(): string[] {
    const removed: string[] = [];
    for (const [bucket, limit] of Object.entries(limits)) {
      const members = [...entries.values()]
        .map(({ record }) => record)
        .filter(({ kind, gone }) => (gone ? 'gone' : kind) === bucket);
      if (members.length <= limit) continue;
      members.sort((a, b) => compare(a.lastAt, b.lastAt));
      for (const { id } of members.slice(0, members.length - limit)) {
        entries.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  /** 去掉过期的、超过上限的，返回去掉的 id */
  function prune(): Set<string> {
    const removed = new Set<string>();
    const before = now().getTime() - expiryMs;
    for (const { record } of entries.values()) {
      if (record.gone || Date.parse(record.lastAt) > before) continue;
      entries.delete(record.id);
      removed.add(record.id);
    }
    for (const id of evict()) removed.add(id);
    return removed;
  }

  /** 把这些 id 此刻的样子写进库，一次写完：还记着的写下，去掉了的删掉 */
  function commit(ids: ReadonlySet<string>): void {
    if (ids.size === 0) return;
    const written = [...ids].flatMap((id) => entries.get(id) ?? []);
    let saved = true;
    try {
      store.save({
        put: written.map(({ record }) => record),
        remove: [...ids].filter((id) => !entries.has(id)),
      });
    } catch (error) {
      saved = false;
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'contacts.write_failed',
      );
    }
    const triedAt = now().getTime();
    for (const entry of written) Object.assign(entry, { saved, triedAt });
  }

  return {
    /** 前端报告一批事，照先后；马上返回。一批至多写一次库 */
    report(events: readonly ContactEvent[]): void {
      const changed = new Set<string>();
      for (const event of events) {
        const id = apply(event);
        if (id !== undefined) changed.add(id);
      }
      if (changed.size === 0) return;
      for (const id of evict()) changed.add(id);
      commit(changed);
    },

    /**
     * 面板取名单时：给出记着的人或群，最近的在前。群里含 bot 已经不在里面的（gone），由调用方去掉。
     * 顺带清理和取头像：去掉过期的；去掉没有会话的 gone（有会话的留着，不然那个会话又会被当成能加的群）；把最近来的里
     * 该取头像的交给头像的队列；不再用得着的头像记录去掉。elsewhere 是别处还用得着的 id：发过言的、有会话的
     */
    list(kind: ContactRecord['kind'], elsewhere: Iterable<string>): ContactRecord[] {
      const known = new Set(elsewhere);
      const changed = prune();
      for (const { record, saved } of entries.values()) {
        const useless = kind === 'group' && record.gone && !known.has(record.id);
        if (useless) entries.delete(record.id);
        // 上次没写成、还没到再写的时候的，趁这时写
        if (useless || !saved) changed.add(record.id);
      }
      commit(changed);
      const records = [...entries.values()]
        .map(({ record }) => record)
        .filter((record) => record.kind === kind)
        .sort((a, b) => compare(b.lastAt, a.lastAt));
      const present = records.filter((record) => !record.gone);
      avatars?.request('telegram', present, avatarsPerList);
      for (const { id } of present) known.add(id);
      avatars?.forget('telegram', kind, known);
      return records;
    },
  };
}

function readAll(store: ContactStore): ContactRecord[] {
  try {
    return store.all();
  } catch (error) {
    const reason = (error as Error).message;
    throw new Error(`无法读取白名单外联系人与群组（web.db）：${reason}`, { cause: error });
  }
}

/** 几个时间（ISO）里最早的 */
function earliest(first: string, ...others: Array<string | undefined>): string {
  return others.reduce<string>(
    (at, other) => (other !== undefined && other < at ? other : at),
    first,
  );
}

/** 按文字的先后比较（ISO 的时间照这个就是时间的先后） */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 陌生人自己起的名字：去掉控制字符、换行、改变文字方向的字符（会打乱旁边的字），截短 */
function clean(text: string): string {
  const plain = text.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, '').trim();
  return [...plain].slice(0, maxNameChars).join('');
}
