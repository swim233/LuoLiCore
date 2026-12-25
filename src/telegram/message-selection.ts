import {
  imageMark,
  platformIdsOf,
  stickerPlaceholder,
  type ConversationStore,
  type Message,
  type StoredMessage,
} from '../core/index.js';

/* 要删除的是哪几条（ADR-0048）：照她给的编号、范围、条数，从会话的记录里定下一串 Telegram 的消息编号。只读记录，不向 Telegram
   发请求。
   - 发按钮之前算好，点了以后不重算：期间来的新消息不会被算进去。
   - 普通群、私聊的编号是这个 bot 所有聊天共用的，范围里没有记录的多半是别的聊天的，不能要。
   - 编的编号可能正好是下一条新消息，宁可整个不做。 */

/** Telegram 一次最多删多少条 */
const maxDeletions = 100;

/** Telegram 只让删这么久以内发出的 */
export const deletableMs = 48 * 3_600_000;

/** 一批读多少条记录 */
const pageSize = 200;

/** 删哪几条，她填的原样。uid 是 self 时是她自己发出的 */
export type MessageSelect = {
  ids?: readonly number[] | undefined;
  from?: number | undefined;
  to?: number | undefined;
  last?: number | undefined;
  uid?: string | undefined;
};

/** 引起这次回复的一条消息：它在核心里的 id、在 Telegram 上的编号 */
export type TriggerRef = { messageId: string; platformMessageId?: string };

/** 一条记录（一条消息、整个相册、她的一次回复）里要删的几条 */
export type SelectedRecord = {
  /** 在核心里的消息 id */
  messageId: string;
  /** 要删的编号，从小到大 */
  ids: number[];
  /** 是她自己发出的 */
  own: boolean;
  /** 发言人的显示名；她自己的没有 */
  name?: string;
  /** 内容，原样 */
  text: string;
};

export type Selection = {
  /** 填的是范围的两头（没有填 uid）、最近几条或某个用户的，还是一个个的编号 */
  by: 'range' | 'recent' | 'ids';
  /** 要删的全部编号，从小到大，至少一个 */
  ids: number[];
  /** 其中有记录的，照编号的先后 */
  records: SelectedRecord[];
  /** 其中没有记录的 */
  unrecorded: number[];
  /** 另有几条超过了 48 小时，不在上面。没有记录的，只有一个个点名的（ids）才算进来 */
  expired: number;
};

export type SelectionRefusal = {
  reason: 'bad-input' | 'bad-uid' | 'too-many' | 'unknown-id' | 'none' | 'expired';
  error: string;
};

const refuse = (reason: SelectionRefusal['reason'], error: string) => ({
  ok: false as const,
  reason,
  error,
});
const tooMany = (count: number) =>
  refuse('too-many', `此范围有 ${count} 个编号，一次最多 ${maxDeletions} 个，未删除任何消息`);

/**
 * 定下要删的编号。
 * - trigger 是「触发的那条」：引起这次回复的几条里编号最大的。范围最多到它前面一条，最近几条也从那里数起：「从这条删到现在」
 *   她常把结束填成它，照字面会把要求本身也删掉。
 * - unseen 是这次回复开始以后才来的消息（编号）：她没有看到过，编的编号可能正好是它们，照没有记录的办。
 * - expiredBefore：在这一刻之前发出的，等到点了按钮可能已经超过 48 小时了。
 * - 编号在一个聊天里一直变大，和记录的先后大致相同：从新到旧读，一整批都比要的小时就不再往前读。
 */
export async function selectMessages({
  store,
  select,
  triggers,
  unseen,
  supergroup,
  botId,
  expiredBefore,
}: {
  store: Pick<ConversationStore, 'page' | 'get'>;
  select: MessageSelect;
  triggers: readonly TriggerRef[];
  unseen: ReadonlySet<number>;
  supergroup: boolean;
  botId: string | undefined;
  /** 毫秒 */
  expiredBefore: number;
}): Promise<({ ok: true } & Selection) | ({ ok: false } & SelectionRefusal)> {
  const { ids, from, to, last } = select;
  if ([ids, from, last].filter((value) => value !== undefined).length !== 1) {
    return refuse('bad-input', 'ids、from、last 须填写且仅填写其中一项');
  }
  if (to !== undefined && from === undefined) return refuse('bad-input', 'to 须与 from 一同填写');
  // 她填不了这么多（见工具的参数），别的插件交来的可能有
  if (last !== undefined && last > maxDeletions) return tooMany(last);
  if (select.uid !== undefined && ids) return refuse('bad-input', 'uid 须与 from 或 last 一同填写');
  const uid = uidOf(select.uid, botId);
  if (uid === undefined && select.uid !== undefined) return refuse('bad-uid', 'uid 须为正整数');

  const triggerRecords = new Set(triggers.map(({ messageId }) => messageId));
  const newest = triggers
    .map(({ messageId, platformMessageId }) => ({ messageId, id: Number(platformMessageId ?? 0) }))
    .reduce((a, b) => (b.id > a.id ? b : a), { messageId: '', id: 0 });
  const trigger = newest.id;

  const asked = ids && new Set(ids);
  const lowestAsked = Math.min(...[...(asked ?? [])].filter((id) => id > 0));
  const low = Math.max(1, from ?? 1);
  const high = Math.min(to ?? Infinity, trigger - 1);
  // 超级群的范围里没有记录的也算，照编号数就行，不用读记录
  if (from !== undefined && supergroup && uid === undefined && high - low >= maxDeletions) {
    return tooMany(high - low + 1);
  }

  /** 一条记录里要的编号（删没删过、过没过期都算） */
  function wanted(record: RecordedMessage): number[] {
    if (asked) {
      if (record.first !== undefined && asked.has(record.first)) return record.ids;
      return record.ids.filter((id) => asked.has(id));
    }
    if (uid !== undefined && (uid === 'self' ? !record.own : record.uid !== uid)) return [];
    if (last !== undefined && triggerRecords.has(record.messageId)) return [];
    return record.ids.filter((id) => id >= low && id <= high);
  }

  let picked: Array<{ id: number; record: RecordedMessage }> = [];
  let count = 0;
  /** 有记录的编号，只记要的那些 */
  const recorded = new Set<number>();
  /** 有记录、已经超过 48 小时的里最大的编号：比它小的都超过了 */
  let newestExpired = 0;
  const isExpired = (record: RecordedMessage) => !(record.at > expiredBefore);
  /** 比它小的编号不要了 */
  const lowest = () => {
    if (asked) return lowestAsked;
    if (last === undefined) return low;
    return picked.length < last ? 0 : picked[last - 1]!.id;
  };

  let before: number | undefined;
  for (;;) {
    const page = await store.page({ ...(before === undefined ? {} : { before }), limit: pageSize });
    let top = 0;
    for (const entry of page.entries) {
      const record = recordOf(entry);
      const largest = record?.ids.at(-1);
      if (!record || largest === undefined) continue;
      top = Math.max(top, largest);
      if (isExpired(record)) newestExpired = Math.max(newestExpired, largest);
      if (largest > trigger && record.ids.some((id) => unseen.has(id))) continue;
      for (const id of wanted(record)) {
        recorded.add(id);
        if (record.deleted.has(id)) continue;
        count++;
        // 多得做不成了的只数数
        if (last !== undefined || picked.length <= maxDeletions) picked.push({ id, record });
      }
    }
    if (last !== undefined) picked = picked.sort((a, b) => b.id - a.id).slice(0, last);
    if (!page.hasMore || (top > 0 && top < lowest())) break;
    before = page.entries[0]!.seq;
  }

  const unrecorded: number[] = [];
  if (asked) {
    // 触发的那条回复的那一条：没有记录，也知道它就在这个聊天里
    const replied = await repliedId(store, newest.messageId);
    const missing = [...asked].filter((id) => !recorded.has(id));
    const unknown = missing.filter(
      (id) => id !== replied && !(supergroup && id > 0 && id < trigger),
    );
    if (unknown.length > 0) {
      return refuse('unknown-id', `没有编号为 ${unknown.join('、')} 的消息，未执行`);
    }
    unrecorded.push(...missing);
  } else if (from !== undefined && supergroup && uid === undefined) {
    for (let id = low; id <= high; id++) if (!recorded.has(id)) unrecorded.push(id);
  }
  if (last === undefined && count + (asked ? unrecorded.length : 0) > maxDeletions) {
    return tooMany(count + (asked ? unrecorded.length : 0));
  }

  const alive = picked.filter(({ record }) => !isExpired(record));
  const aliveUnrecorded = unrecorded.filter((id) => id > newestExpired);
  // 范围里没有记录的，多半本来就没有这条消息，不算进去；点名的少了要让点的人知道
  const expired =
    picked.length - alive.length + (asked ? unrecorded.length - aliveUnrecorded.length : 0);
  if (alive.length + aliveUnrecorded.length === 0) {
    return expired + unrecorded.length > 0
      ? refuse('expired', '所选的消息均已超过 48 小时，Telegram 不允许删除')
      : refuse('none', '没有符合条件的消息，未执行');
  }
  const ascending = (a: number, b: number) => a - b;
  return {
    ok: true,
    by: asked ? 'ids' : from !== undefined && uid === undefined ? 'range' : 'recent',
    ids: [...alive.map(({ id }) => id), ...aliveUnrecorded].sort(ascending),
    records: grouped(alive),
    unrecorded: aliveUnrecorded.sort(ascending),
    expired,
  };
}

/** 参数里的 uid 认成记录里的写法：她自己是 self，别人是没有前导零的正整数。没有填写、认不出时没有 */
function uidOf(uid: string | undefined, botId: string | undefined): string | undefined {
  if (uid === undefined || uid === 'self') return uid;
  const id = /^\d+$/.test(uid) ? Number(uid) : 0;
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  return String(id) === botId ? 'self' : String(id);
}

/** 记录里的一条，只留挑选、写确认消息要的几样（一次可能读过很多条，不留整条） */
type RecordedMessage = {
  messageId: string;
  /** 它在 Telegram 上的全部编号，从小到大 */
  ids: number[];
  /** 相册的第一条（她在标签里看到的 id 是它）；别的没有 */
  first?: number;
  deleted: ReadonlySet<number>;
  own: boolean;
  uid?: string;
  name?: string;
  /** 发出的时间（毫秒）；读不出来时是 NaN */
  at: number;
  message: Message;
};

function recordOf({ message, createdAt }: StoredMessage): RecordedMessage | undefined {
  const { metadata } = message;
  if (message.role === 'system' || metadata?.event) return undefined;
  const own = message.role === 'assistant';
  const ids = platformIdsOf(message)
    .map(Number)
    .filter(Number.isSafeInteger)
    .sort((a, b) => a - b);
  const { id: uid, name } = metadata?.author ?? {};
  return {
    messageId: message.id,
    ids,
    ...(!own && metadata?.platformMessageId !== undefined
      ? { first: Number(metadata.platformMessageId) }
      : {}),
    deleted: new Set(metadata?.deletedMessageIds?.map(Number)),
    own,
    ...(uid === undefined ? {} : { uid }),
    ...(name === undefined ? {} : { name }),
    at: Date.parse(createdAt),
    message,
  };
}

/** 照记录合起来，先后照各条里最小的编号 */
function grouped(picked: ReadonlyArray<{ id: number; record: RecordedMessage }>): SelectedRecord[] {
  const records = new Map<string, SelectedRecord>();
  for (const { id, record } of [...picked].sort((a, b) => a.id - b.id)) {
    const known = records.get(record.messageId);
    if (known) known.ids.push(id);
    else {
      const { messageId, own, name, message } = record;
      records.set(messageId, {
        messageId,
        ids: [id],
        own,
        ...(name === undefined ? {} : { name }),
        text: textOf(message),
      });
    }
  }
  return [...records.values()];
}

/** 一条消息的内容：文字照原文，图片、贴纸写成占位，照它们在消息里的先后 */
function textOf({ role, parts, metadata }: Message): string {
  return parts
    .flatMap((part) => {
      if (part.type === 'text') return [part.text];
      if (part.type !== 'file' || role !== 'user') return [];
      const sticker = metadata?.stickers?.find(({ url }) => url === part.url);
      return [sticker ? stickerPlaceholder(sticker.emoji) : imageMark];
    })
    .join('\n');
}

/** 一条消息回复的那一条的编号（同一个聊天里的才有） */
async function repliedId(
  store: Pick<ConversationStore, 'get'>,
  messageId: string,
): Promise<number | undefined> {
  const target = (await store.get(messageId))?.metadata?.replyTo;
  if (!target || target.external || target.platformMessageId === undefined) return undefined;
  return Number(target.platformMessageId);
}
