import type { Author, DeletedMessage, Storage } from '../core/index.js';
import {
  confirmMs,
  createConfirmations,
  failureForChat,
  failureOf,
  isSupergroup,
  lookUp,
  noRightsText,
  plainLine,
  type ConfirmApi,
  type ConfirmDeps,
  type ConfirmOutcome,
  type ConfirmRequest,
  type Failure,
} from './confirm.js';
import {
  deletableMs,
  selectMessages,
  type MessageSelect,
  type SelectedRecord,
  type Selection,
  type SelectionRefusal,
  type TriggerRef,
} from './message-selection.js';

/* 删除消息（ADR-0048）。是不是 owner 要求的由核心服务先看过（见 plugin-host/owner-request.ts）；删哪几条见
   message-selection.ts，发按钮、认点击见 confirm.ts。这里管中间的：看她有没有权限，写确认消息，删，删掉的移出她的上下文。
   被删的内容只写在确认消息里给点的人看，点了以后换掉，也不写进给她的事件。 */

/** 48 小时照点按钮的最后一刻算，再多留一点：Telegram 收到要时间，两边的钟也不一定一样准 */
const marginMs = confirmMs + 60_000;

/** 确认消息里最多列几行 */
const maxRows = 10;
/** 一行里的内容最多几个字 */
const maxTextChars = 20;

/** 向 Telegram 发的几样（适配器实现，见 adapter.ts）；没成时抛错 */
export type MessageApi = ConfirmApi & {
  /** getChatMember 的 ChatMember，原样 */
  member(chatId: string, uid: string): Promise<unknown>;
  /** getChat 的 ChatFullInfo，原样 */
  chat(chatId: string): Promise<unknown>;
  /** 一次请求删几条，最多 100 条 */
  deleteMessages(chatId: string, ids: readonly number[]): Promise<void>;
};

/** 核心服务交来的一次要求 */
export type DeleteRequest = ConfirmRequest & {
  select: MessageSelect;
  /** 引起这次回复的几条消息 */
  triggers: readonly TriggerRef[];
};

export type DeleteOutcome = ConfirmOutcome<SelectionRefusal['reason'] | Failure['kind']>;

export type Messages = ReturnType<typeof createMessages>;

export function createMessages({
  api,
  storage,
  botName,
  unseen,
  onDeleted,
  ...deps
}: ConfirmDeps & {
  api: MessageApi;
  storage: Pick<Storage, 'openConversation'>;
  /** bot 自己的显示名 */
  botName: () => string | undefined;
  /** 这个会话正在进行的那次回复开始以后才来的消息（编号，见 bot.ts） */
  unseen: (conversationId: string) => ReadonlySet<number>;
  /** 删掉了：记下来，移出上下文。不抛错 */
  onDeleted: (
    conversationId: string,
    deleted: readonly DeletedMessage[],
    by: Author,
  ) => Promise<void>;
}) {
  const { botId, logger } = deps;
  const confirmations = createConfirmations('message', { api, ...deps });

  /** 一次要求：定下删哪几条，看权限，发按钮。被中止时抛出中止的原因 */
  async function remove(request: DeleteRequest): Promise<DeleteOutcome> {
    const { conversationId, chatId, select, triggers, signal } = request;
    const stop = confirmations.blocked(request);
    if (stop) return { ok: false, reason: stop };
    const selection = await selectMessages({
      store: await storage.openConversation(conversationId),
      select,
      triggers,
      unseen: unseen(conversationId),
      supergroup: isSupergroup(chatId),
      botId: botId(),
      expiredBefore: confirmations.now() + marginMs - deletableMs,
    });
    if (!selection.ok) return selection;

    const { records, unrecorded, ids } = selection;
    const allOwn = unrecorded.length === 0 && records.every(({ own }) => own);
    // 私聊里两边的都能删。群里删自己的不用权限；没有记录的不知道是谁的，当作别人的
    const [own, chat] = await Promise.all([
      Number(chatId) < 0 && !allOwn ? lookUp(() => api.member(chatId, botId() ?? '')) : undefined,
      // 分话题的只有超级群；一个个的编号不会带上别的话题的
      isSupergroup(chatId) && selection.by !== 'ids' ? lookUp(() => api.chat(chatId)) : undefined,
    ]);
    if (own && !own.ok) return own;
    // 只有管理员的身份里才有这一项
    if (own && own.found.can_delete_messages !== true) {
      return { ok: false, reason: 'no-rights', error: noRightsText };
    }
    signal.throwIfAborted();

    const fields = { action: 'delete', conversationId, chatId, messages: ids.length };
    return confirmations.ask(request, {
      line: lineOf(selection),
      details: [
        ...rowsOf(selection, botName() ?? ''),
        ...(selection.expired > 0 ? [`另有 ${selection.expired} 条已超过 48 小时，不会删除`] : []),
        // 查不到时不写
        ...(chat?.ok && chat.found.is_forum === true
          ? ['此群聊分话题，其他话题中的消息也包含在内']
          : []),
      ],
      verb: '删除',
      fields,
      async run(by) {
        try {
          await api.deleteMessages(chatId, ids);
        } catch (error) {
          const failure = failureOf(error);
          logger.info({ ...fields, result: failure.kind }, 'telegram.message_result');
          return { ok: false, reason: failureForChat(failure) };
        }
        logger.info({ ...fields, result: 'done' }, 'telegram.message_result');
        await onDeleted(
          conversationId,
          records.map((record) => ({
            messageId: record.messageId,
            platformMessageIds: record.ids.map(String),
          })),
          by,
        );
        return { ok: true };
      },
    });
  }

  return {
    remove,
    owns: confirmations.owns,
    clicked: confirmations.clicked,
    close: confirmations.close,
  };
}

/** 确认消息的第一行：不带内容（见 confirm.ts 的 ConfirmAction） */
function lineOf({ by, ids, unrecorded }: Selection): string {
  if (by !== 'range') return `删除 ${ids.length} 条消息`;
  const recorded = ids.length - unrecorded.length;
  return `删除编号 ${ids[0]} 至 ${ids.at(-1)} 的消息，有记录的 ${recorded} 条`;
}

/** 确认消息里写要删的是什么的几行 */
function rowsOf({ by, ids, records, unrecorded }: Selection, botName: string): string[] {
  const rows = [
    ...records.map((record) => ({ ids: record.ids, text: rowOf(record, botName) })),
    ...unrecorded.map((id) => ({ ids: [id], text: `编号 ${id}（没有记录）` })),
  ].sort((a, b) => a.ids[0]! - b.ids[0]!);
  if (by === 'range' || (by === 'recent' && rows.length > maxRows)) {
    const [first, last] = [records[0], records.at(-1)];
    if (!first || !last) return [];
    return [`最早：${rowOf(first, botName)}`, `最晚：${rowOf(last, botName)}`];
  }
  const listed = rows.slice(0, maxRows);
  const left = ids.length - listed.reduce((sum, row) => sum + row.ids.length, 0);
  return [...listed.map(({ text }) => text), ...(left > 0 ? [`另有 ${left} 条未列出`] : [])];
}

/**
 * 一条记录写成「张三「加微信领红包」」。名字、内容里的「」换成『』：关不上外面的引号，冒充不了别人的一条。没有内容也留一对
 * 空的：只剩名字的话，名字起成「另有 3 条已超过 48 小时，不会删除」就和真的那一行一样
 */
function rowOf({ own, name = '', text }: SelectedRecord, botName: string): string {
  const [who, said] = [own ? botName : name, text].map((part) =>
    plainLine(part).replaceAll('「', '『').replaceAll('」', '』'),
  ) as [string, string];
  const chars = [...said];
  const shown = chars.length > maxTextChars ? `${chars.slice(0, maxTextChars).join('')}…` : said;
  return `${who}「${shown}」`;
}
