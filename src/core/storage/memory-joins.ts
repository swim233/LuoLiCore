import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { pickRef } from '../refs.js';
import { memoryFrom } from './memories.js';
import type {
  Memory,
  MemoryActor,
  MemoryBackup,
  MemoryJoin,
  MemoryJoinConversation,
  MemoryJoinCounts,
  MemoryJoinUndo,
  MemoryTidy,
  StorageOptions,
} from './types.js';

// 几个会话的记忆合并成一份、撤销（ADR-0042）。「合并往事」（memory-merge.ts、mergeMemories）是把久远的记忆并进往事，
// 和这里不是一回事：合并成的那一份叫 shared，合并这个动作叫 join。
//
// 一条记忆属于哪一份看 memories.shared：0 是它那个会话自己的，1 是合并后的那份的；conversation_id 两种都是在哪个会话里
// 新增的，合并时不改。哪个会话用合并后的那份看 conversations.shared_memory。有没撤销的合并时才有合并后的那份。
// 「会话加编号」认是不是同一条，记忆、留底、原样里都是；同一条通常只在一份里。会话离开、加入好几次，中间又恢复留底、
// 撤销删除时，合并后的那份和会话自己的里可能各有一个，撤到底就成了内容一样的两条：极少见，不丢东西，不另处理。
//
// 撤销不是把合并以后的改动倒着做回去，是照合并之前另存的原样（memory_join_originals）换回来：合并以后一条里可能已经
// 并进了几条的信息，倒不回去。合并以后新增的，凭「会话加编号不在原样里」认出来，留在新增它的会话，放回的是别处动它
// 之前的那一版（ownVersion）：owner 填错成别人时，在网页上改进去的话不能留在那个人的私聊里

type Row = Record<string, SQLOutputValue>;

/** 从 memories 抄到原样、从原样抄回来的列：除 id 以外的全部。先后靠抄的时候照原来的 id 排，不靠 id 本身 */
const columns =
  'conversation_id, ref, content, created_at, updated_at, created_by, updated_by, digest, shared, own_version';

const textOf = (value: SQLOutputValue | undefined) => (value === null ? undefined : String(value));

/**
 * 合并、撤销用的几步，都是同步的；要写库的（join、undo、leave、prune）由调用方放在一个事务里，出错时整个不算。
 * newRef 生成一个随机的编号（重不重复这里查），backUp 同 sqlite.ts 的
 */
export function memoryJoins(
  db: DatabaseSync,
  {
    sharesMemory,
    newRef,
    backUp,
  }: {
    sharesMemory: NonNullable<StorageOptions['sharesMemory']>;
    newRef: () => string;
    backUp: (
      conversationId: string,
      kind: MemoryBackup['kind'],
      memory: Memory,
      changedAt: string,
      changedBy: MemoryActor,
    ) => void;
  },
) {
  // 几个会话一起查、一起改时，会话 id 放进一个 JSON 数组
  const inList = (column: string) => `${column} IN (SELECT value FROM json_each(:ids))`;

  const listJoins = db.prepare('SELECT * FROM memory_joins ORDER BY id');
  const joinById = db.prepare('SELECT * FROM memory_joins WHERE id = ?');
  // 没有撤销的，最近的在前
  const activeJoins = db.prepare(
    'SELECT * FROM memory_joins WHERE undone_at IS NULL ORDER BY id DESC LIMIT 2',
  );
  const joinedConversations = db.prepare(
    `SELECT c.id, c.platform, c.platform_conversation_id, c.title, m.memories
     FROM memory_join_conversations m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.join_id = ? AND m.joined = 1 ORDER BY c.created_at, c.rowid`,
  );
  const membersBefore = db.prepare(
    'SELECT conversation_id FROM memory_join_conversations WHERE join_id = ? AND joined = 0',
  );
  const conversations = db.prepare(
    `SELECT id, platform, platform_conversation_id, title, shared_memory FROM conversations
     ORDER BY created_at, rowid`,
  );
  // 合并后的那份的，加上这几个会话自己的
  const memoriesFor = db.prepare(
    `SELECT * FROM memories WHERE shared = 1 OR ${inList('conversation_id')}
     ORDER BY created_at, id`,
  );
  const sharedRefs = db.prepare(
    `SELECT ref, NULL AS conversation_id FROM memories WHERE shared = 1
     UNION SELECT ref, conversation_id FROM memory_backups WHERE join_id IS NOT NULL
     ORDER BY conversation_id DESC`,
  );
  const ownRefs = db.prepare(
    `SELECT ref FROM memories WHERE conversation_id = :id AND shared = 0
     UNION SELECT ref FROM memory_backups WHERE conversation_id = :id AND join_id IS NULL
     ORDER BY ref`,
  );
  const refUsed = db.prepare(
    `SELECT EXISTS (SELECT 1 FROM memories WHERE ref = :ref)
         OR EXISTS (SELECT 1 FROM memory_backups WHERE ref = :ref)
         OR EXISTS (SELECT 1 FROM memory_join_originals WHERE ref = :ref) AS used`,
  );
  const changeRef = db.prepare(
    'UPDATE memories SET ref = :to WHERE conversation_id = :id AND ref = :from AND shared = 0',
  );
  const changeBackupRef = db.prepare(
    `UPDATE memory_backups SET ref = :to
     WHERE conversation_id = :id AND ref = :from AND join_id IS NULL`,
  );
  const changeOriginalRef = db.prepare(
    'UPDATE memory_join_originals SET ref = :to WHERE conversation_id = :id AND ref = :from',
  );
  const insertJoin = db.prepare(
    `INSERT INTO memory_joins (joined_at, joined_by, owner, existing, duplicates, total)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insertJoinConversation = db.prepare(
    `INSERT INTO memory_join_conversations (join_id, conversation_id, joined, memories)
     VALUES (?, ?, ?, ?)`,
  );
  const saveOriginals = db.prepare(
    `INSERT INTO memory_join_originals (join_id, ${columns})
     SELECT :join, ${columns} FROM memories
     WHERE shared = 1 OR ${inList('conversation_id')} ORDER BY id`,
  );
  const listOriginals = db.prepare(
    'SELECT conversation_id, ref, digest, shared FROM memory_join_originals WHERE join_id = ?',
  );
  const restoreOriginals = db.prepare(
    `INSERT INTO memories (${columns})
     SELECT ${columns} FROM memory_join_originals WHERE join_id = ? ORDER BY id`,
  );
  // 会话自己那份里和原样是同一条的
  const deleteReplaced = db.prepare(
    `DELETE FROM memories WHERE shared = 0 AND EXISTS (
       SELECT 1 FROM memory_join_originals o
       WHERE o.join_id = ?
         AND o.conversation_id = memories.conversation_id AND o.ref = memories.ref)`,
  );
  const deleteById = db.prepare('DELETE FROM memories WHERE id = ?');
  const setDigest = db.prepare(
    'UPDATE memories SET content = ?, updated_at = ?, updated_by = ? WHERE id = ?',
  );
  const shareMemories = db.prepare(
    `UPDATE memories SET shared = 1 WHERE shared = 0 AND ${inList('conversation_id')}`,
  );
  const shareBackups = db.prepare(
    `UPDATE memory_backups SET join_id = :join
     WHERE join_id IS NULL AND ${inList('conversation_id')}`,
  );
  const share = db.prepare(`UPDATE conversations SET shared_memory = 1 WHERE ${inList('id')}`);
  const unshare = db.prepare(`UPDATE conversations SET shared_memory = 0 WHERE ${inList('id')}`);

  const listShared = db.prepare('SELECT * FROM memories WHERE shared = 1 ORDER BY id');
  const deleteShared = db.prepare('DELETE FROM memories WHERE shared = 1');
  const ownDigest = db.prepare(
    'SELECT * FROM memories WHERE conversation_id = ? AND digest = 1 AND shared = 0',
  );
  const insertMemory = db.prepare(
    `INSERT INTO memories (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  );
  // 编号在一份记忆里有没有被占着：合并后的那份，或者会话自己的
  const refTaken = db.prepare(
    `SELECT 1 FROM memories
     WHERE ref = :ref AND shared = :shared AND (:shared = 1 OR conversation_id = :id)`,
  );
  // 撤销一次合并时，它带进来的、它以后记下的留底：那条记忆撤销以后还在合并后的那份里的，和还用那份的会话的，换到更早的
  // 那次合并名下；其余还给会话自己
  const keepBackups = db.prepare(
    `UPDATE memory_backups SET join_id = :to
     WHERE join_id = :join AND (${inList('conversation_id')} OR EXISTS (
       SELECT 1 FROM memory_join_originals o
       WHERE o.join_id = :join AND o.shared = 1
         AND o.conversation_id = memory_backups.conversation_id AND o.ref = memory_backups.ref))`,
  );
  const returnBackups = db.prepare('UPDATE memory_backups SET join_id = NULL WHERE join_id = ?');
  const markUndone = db.prepare('UPDATE memory_joins SET undone_at = ? WHERE id = ?');
  // 不再需要的原样：撤销过的，合并得早于某个时刻的
  const outdated = 'has_originals = 1 AND (undone_at IS NOT NULL OR joined_at < :before)';
  const deleteOriginals = db.prepare(
    `DELETE FROM memory_join_originals
     WHERE join_id IN (SELECT id FROM memory_joins WHERE ${outdated})`,
  );
  const forgetOriginals = db.prepare(`UPDATE memory_joins SET has_originals = 0 WHERE ${outdated}`);

  // 合并以后的整理（见 MemoryTidy），记在那一次合并名下：开始、做完都要它仍是最近一次没撤销的
  const isLatest = 'id = (SELECT MAX(id) FROM memory_joins WHERE undone_at IS NULL)';
  const untidied = db.prepare(
    `SELECT id, tidy_attempts, (SELECT COUNT(*) FROM memories WHERE shared = 1) AS memories
     FROM memory_joins WHERE ${isLatest} AND tidied_at IS NULL`,
  );
  const startTidy = db.prepare(
    `UPDATE memory_joins SET tidy_attempts = tidy_attempts + 1
     WHERE id = ? AND ${isLatest} AND tidied_at IS NULL`,
  );
  const cancelTidy = db.prepare(
    `UPDATE memory_joins SET tidy_attempts = tidy_attempts - 1
     WHERE id = ? AND tidy_attempts > 0`,
  );
  const finishTidy = db.prepare(
    `UPDATE memory_joins SET tidied_at = :at WHERE id = :join AND ${isLatest}`,
  );

  const conversationOf = (row: Row) => ({
    id: String(row.id),
    platform: String(row.platform),
    platformConversationId: textOf(row.platform_conversation_id),
    title: textOf(row.title),
  });

  const joinOf = (row: Row): MemoryJoin => {
    const owner = textOf(row.owner);
    const undoneAt = textOf(row.undone_at);
    return {
      id: Number(row.id),
      at: String(row.joined_at),
      by: String(row.joined_by) as MemoryJoin['by'],
      ...(owner === undefined ? {} : { owner }),
      conversations: joinedConversations
        .all(Number(row.id))
        .map((item) => ({ ...conversationOf(item), memories: Number(item.memories) })),
      existing: Number(row.existing),
      duplicates: Number(row.duplicates),
      total: Number(row.total),
      ...(undoneAt === undefined ? {} : { undoneAt }),
    };
  };

  /** 最近一次没撤销的合并的 id 和当时的 owner；没有合并过、都撤销了时为 undefined */
  const current = (): { id: number; owner?: string } | undefined => {
    const row = activeJoins.get();
    return row && { id: Number(row.id), owner: textOf(row.owner) };
  };

  /** 此刻在用、没在用合并后的那份的会话，按建立的先后 */
  const members = (sharing: boolean) =>
    conversations
      .all()
      .filter((row) => (Number(row.shared_memory) === 1) === sharing)
      .map(conversationOf);

  /**
   * 合并成什么样，只算不写：哪些会话参加，内容相同的去掉哪几条，几段往事接成什么。没有要合并的时为 undefined
   */
  function plan(owner: string | undefined) {
    const active = current();
    const joining = members(false).filter((conversation) => sharesMemory(conversation, owner));
    // 换了 owner、他还没有私聊时也合并：记下这个 owner，私聊建好就用这一份
    if (active && joining.length === 0 && (owner === undefined || owner === active.owner)) {
      return undefined;
    }
    const ids = JSON.stringify(joining.map(({ id }) => id));
    const rows = memoriesFor.all({ ids });
    const ordinary = rows.filter((row) => Number(row.digest) === 0);

    // 内容相同的留最后改动较新的那条，一样新的留先新增的（rows 就是这个先后）
    const kept = new Map<string, Row>();
    const removed: Row[] = [];
    for (const row of ordinary) {
      const same = kept.get(String(row.content));
      if (same && String(row.updated_at) <= String(same.updated_at)) removed.push(row);
      else {
        if (same) removed.push(same);
        kept.set(String(row.content), row);
      }
    }

    // 几段往事按新增的先后接在最早的那一段后面，内容相同的只留一段；改动的时间、谁最后改的取最近改过的那一段的
    const digests = rows.filter((row) => Number(row.digest) === 1);
    const [first, ...rest] = digests;
    const latest = digests.reduce<Row | undefined>(
      (a, b) => (a && String(a.updated_at) >= String(b.updated_at) ? a : b),
      undefined,
    );
    const digest = first &&
      latest &&
      rest.length > 0 && {
        id: Number(first.id),
        content: [...new Set(digests.map((row) => String(row.content)))].join('\n'),
        updatedAt: String(latest.updated_at),
        updatedBy: String(latest.updated_by),
      };

    const countOf = (id: string) =>
      ordinary.filter((row) => Number(row.shared) === 0 && row.conversation_id === id).length;
    const counts: MemoryJoinCounts = {
      conversations: joining.map((item): MemoryJoinConversation => ({
        ...item,
        memories: countOf(item.id),
      })),
      existing: ordinary.filter((row) => Number(row.shared) === 1).length,
      duplicates: removed.length,
      total: ordinary.length - removed.length,
    };
    return { ids, counts, digest, removed: [...removed, ...rest].map((row) => Number(row.id)) };
  }

  /**
   * 参加的会话的编号（记忆的、留底的）和合并后的那份、和先参加的会话撞上了的，换一个新的，同一个会话的记忆、留底和以前
   * 存的原样一起换。留底里的也要分开：不然恢复时会改到、挡住另一个会话的那一条
   */
  function separateRefs(joining: readonly { id: string }[]): void {
    // 占着的编号。合并后的那份里只有留底在用的，记着是哪个会话的：这个会话离开以前留下的，和它现在的是同一条，不算撞上。
    // 有记忆在用的（查出来排在后面，盖过留底的）谁来都算撞上
    const taken = new Map(
      sharedRefs.all().map((row) => [String(row.ref), textOf(row.conversation_id)]),
    );
    for (const { id } of joining) {
      for (const row of ownRefs.all({ id })) {
        const from = String(row.ref);
        if (!taken.has(from) || taken.get(from) === id) {
          taken.set(from, undefined);
          continue;
        }
        const to = freshRef();
        for (const change of [changeRef, changeBackupRef, changeOriginalRef]) {
          change.run({ id, from, to });
        }
        taken.set(to, undefined);
      }
    }
  }

  /** 哪里都没用过的新编号 */
  const freshRef = (): string =>
    pickRef(newRef, (candidate) => Number(refUsed.get({ ref: candidate })?.used) === 1);

  return {
    current,

    /** 新建的会话用不用合并后的那份 */
    includes(conversation: Parameters<typeof sharesMemory>[0]): boolean {
      const active = current();
      return active !== undefined && sharesMemory(conversation, active.owner);
    },

    all: (): MemoryJoin[] => listJoins.all().map(joinOf),

    preview: (owner: string | undefined): MemoryJoinCounts | undefined => plan(owner)?.counts,

    join({
      owner,
      by,
      at,
    }: {
      owner: string | undefined;
      by: MemoryJoin['by'];
      at: string;
    }): MemoryJoin | undefined {
      const planned = plan(owner);
      if (!planned) return undefined;
      const { ids, counts, digest, removed } = planned;
      const before = members(true);

      // 先换开撞上的编号再存原样：原样里的编号和合并以后的一致，撤销时才认得出哪些是新增的
      separateRefs(counts.conversations);
      const join = Number(
        insertJoin.run(at, by, owner ?? null, counts.existing, counts.duplicates, counts.total)
          .lastInsertRowid,
      );
      for (const { id, memories } of counts.conversations) {
        insertJoinConversation.run(join, id, 1, memories);
      }
      for (const { id } of before) insertJoinConversation.run(join, id, 0, 0);
      saveOriginals.run({ join, ids });

      for (const id of removed) deleteById.run(id);
      if (digest) setDigest.run(digest.content, digest.updatedAt, digest.updatedBy, digest.id);
      shareMemories.run({ ids });
      shareBackups.run({ join, ids });
      share.run({ ids });
      return joinOf(joinById.get(join)!);
    },

    undo({ since, at }: { since: string; at: string }): MemoryJoinUndo {
      const [latest, earlier] = activeJoins.all();
      if (!latest) return { failed: 'none' };
      if (Number(latest.has_originals) === 0 || String(latest.joined_at) < since) {
        return { failed: 'expired' };
      }
      const join = Number(latest.id);
      const joined = joinedConversations.all(join).map((row) => String(row.id));

      // 撤销以后还用合并后的那份的：还剩更早的一次合并时，那时就在用、现在还在用的，和之后建的、照那一次的 owner 该用的
      const using = members(true);
      const before = new Set(membersBefore.all(join).map((row) => String(row.conversation_id)));
      const staying = new Set(
        using
          .filter(
            (conversation) =>
              earlier !== undefined &&
              !joined.includes(conversation.id) &&
              (before.has(conversation.id) || sharesMemory(conversation, textOf(earlier.owner))),
          )
          .map(({ id }) => id),
      );
      const remaining = earlier === undefined ? null : Number(earlier.id);

      const keyOf = (row: Row) => `${String(row.conversation_id)} ${String(row.ref)}`;
      const originals = listOriginals.all(join);
      const known = new Set(originals.map(keyOf));
      const added = listShared.all().filter((row) => !known.has(keyOf(row)));

      // 离开又加入过的会话，自己那份里可能已经有原样里的同一条（删了，再合并以后从留底恢复，撤销那一次时放回来的）：
      // 以原样为准
      deleteReplaced.run(join);
      // 参加过、后来不再用合并后的那份的会话（owner 换了人）可能又有了自己的往事：原来的那段放回以后接在它后面
      const newerDigests = originals
        .filter((row) => Number(row.digest) === 1 && Number(row.shared) === 0)
        .map((row) => ownDigest.get(String(row.conversation_id)))
        .filter((row) => row !== undefined);
      for (const row of newerDigests) deleteById.run(Number(row.id));

      deleteShared.run();
      restoreOriginals.run(join);
      for (const row of newerDigests) {
        const original = ownDigest.get(String(row.conversation_id))!;
        setDigest.run(
          `${String(original.content)}\n${String(row.content)}`,
          String(row.updated_at),
          String(row.updated_by),
          Number(original.id),
        );
      }

      // 合并以后新增的留在新增它的会话。那个会话还在用合并后的那份时，就留在那一份里
      for (const row of added) {
        const id = String(row.conversation_id);
        const memory = memoryFrom(row);
        // 往事例外，不留：它是从全部会话的记忆里并出来的，记在哪个会话名下只看请求记在谁那里，留下的话那个会话
        // （可能是填错了 owner 的别人的私聊）就知道了别处的事。原来的记忆都恢复了，它自己存一条留底，要找还找得到
        if (memory.digest) {
          backUp(id, 'delete', memory, at, 'panel');
          continue;
        }
        const { content, updatedAt, updatedBy } = memory.ownVersion ?? memory;
        const shared = staying.has(id) ? 1 : 0;
        const ref = refTaken.get({ id, shared, ref: memory.ref }) ? freshRef() : memory.ref;
        const { createdAt, createdBy } = memory;
        insertMemory.run(id, ref, content, createdAt, updatedAt, createdBy, updatedBy, 0, shared);
      }

      keepBackups.run({ join, to: remaining, ids: JSON.stringify([...staying]) });
      returnBackups.run(join);
      unshare.run({
        ids: JSON.stringify(using.map(({ id }) => id).filter((id) => !staying.has(id))),
      });
      markUndone.run(at, join);
      return { undone: joinOf(joinById.get(join)!) };
    },

    leave(): string[] {
      const active = current();
      const leaving = members(true)
        .filter((conversation) => !active || !sharesMemory(conversation, active.owner))
        .map(({ id }) => id);
      if (leaving.length > 0) unshare.run({ ids: JSON.stringify(leaving) });
      return leaving;
    },

    prune(before: string): void {
      deleteOriginals.run({ before });
      forgetOriginals.run({ before });
    },

    pendingTidy(): MemoryTidy | undefined {
      const row = untidied.get();
      return (
        row && {
          join: Number(row.id),
          attempts: Number(row.tidy_attempts),
          memories: Number(row.memories),
        }
      );
    },

    startTidy: (join: number): boolean => Number(startTidy.run(join).changes) === 1,

    cancelTidy(join: number): void {
      cancelTidy.run(join);
    },

    finishTidy: (join: number, at: string): boolean =>
      Number(finishTidy.run({ join, at }).changes) === 1,
  };
}
