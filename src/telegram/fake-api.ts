import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TelegramMessage, TelegramUpdate, TelegramUser } from '@chat-adapter/telegram';
import { createFakeMembers, isSupergroupId, type FakeMember } from './fake-members.js';
import { richParts, richRejection } from './fake-rich.js';
import type { MessageEntity } from './footer.js';
import type { TelegramRaw } from './message.js';
import type { InputRichMessage } from './rich.js';

export { richParts } from './fake-rich.js';

/** 测试用的本地 Bot API：收到的请求都记下来，更新由测试推送 */
export type FakeTelegram = Awaited<ReturnType<typeof startFakeTelegram>>;

/**
 * 收到的一个请求：方法、token、请求体（JSON 的原样；multipart 的是各个普通字段，都是字符串）、multipart 里上传的
 * 文件（字段名、文件名、类型、字节）
 */
export type ApiCall = {
  method: string;
  token: string;
  body: Record<string, unknown>;
  uploads?: Upload[];
};

/** multipart 里上传的一个文件 */
export type Upload = { field: string; filename: string; mediaType: string; data: Uint8Array };

/**
 * bot 发出的一个媒体（sendPhoto 等单独一条，或相册里的一项）：发法、上传的文件、说明文字（有时），视频、动图的
 * 宽高、时长和 supports_streaming（有时，照收到的写法）
 */
export type DeliveredMedia = {
  type: 'photo' | 'video' | 'audio' | 'animation' | 'document';
  filename: string;
  mediaType: string;
  data: Uint8Array;
  caption?: string;
  width?: number;
  height?: number;
  duration?: number;
  supportsStreaming?: boolean;
};

export const fakeBot: TelegramUser = {
  id: 999,
  is_bot: true,
  first_name: 'Nori',
  username: 'nori_test_bot',
};

/**
 * 群里看得到的一条 bot 发的消息：哪一种（plain 是 sendMessage 发的普通消息，rich 是 sendRichMessage
 * 发的富文本消息，media 是发文件的几个方法发的一条或一个相册）、在哪个聊天、正文、尾部（有时）、引用了哪条
 * （没引用时没有）。正文与尾部怎么分见 richParts（fake-rich.ts）、plainParts。rich 是收到的 rich_message 原样，
 * entities 是普通消息收到的格式标记原样。media 的正文是说明文字（没有时是空的），另有方法、论坛话题（有时）和
 * 各个媒体
 */
export type Delivered = {
  kind: 'plain' | 'rich' | 'media';
  chatId: string;
  messageId: number;
  text: string;
  footer?: string;
  replyTo?: number;
  rich?: InputRichMessage;
  entities?: MessageEntity[];
  method?: string;
  threadId?: number;
  media?: DeliveredMedia[];
  /** 底下的按钮上的字；编辑时没带按钮就没有了 */
  buttons?: string[];
};

/** 让发送失败：状态码与 Telegram 的说明文字 */
export type SendFailure = { status: number; description: string };

/**
 * 让一个方法的请求失败；retryAfter 是 429 带的等待时间（秒，测试里可以是小数）。给 body 时原样回它，像代理自己回的、
 * 不是 Bot API 的样子
 */
export type CallFailure =
  (SendFailure & { retryAfter?: number }) | { status: number; body: unknown };

/** 一次 getUpdates 出的毛病：过这么久（毫秒）才回应（slow），或者过这么久断开、不回应（drop） */
export type PollFault = { kind: 'slow' | 'drop'; ms: number };

/** 下载文件出的毛病：回这个状态码，断开连接（drop），不回应也不断开（hang） */
export type DownloadFault = number | 'drop' | 'hang';

/** getChat 的 photo（ChatPhoto） */
type ChatPhotoIds = {
  small_file_id: string;
  small_file_unique_id: string;
  big_file_id: string;
  big_file_unique_id: string;
};

/** getUserProfilePhotos 里的一档（PhotoSize） */
type PhotoSizeIds = {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size: number;
};

/**
 * 只实现前端用到的方法：getMe、deleteWebhook、getUpdates（长轮询，只给 allowed_updates 里的，没写时沿用上一次写的）、
 * sendMessage、sendRichMessage、sendChatAction、getFile、登记和撤掉指令菜单的 setMyCommands、deleteMyCommands，
 * 插件编辑、删除 bot 发过的消息用的 editMessageText（只收纯文本）、deleteMessage，删除消息的 deleteMessages（见
 * deleteMessages），取头像、看是不是论坛群的 getChat、
 * getUserProfilePhotos，管理成员的四个（见 fake-members.ts）、应答点击的 answerCallbackQuery，发文件的 sendPhoto、
 * sendVideo、sendAudio、sendAnimation、sendDocument、sendMediaGroup（只收 multipart 上传，见 sendMedia），以及文件下载
 * （/file/bot<token>/<路径>）。其他返回 404（真的 Bot API 对不认识的方法也是 404）。
 * 两种发送的引用照真的 Bot API：被引用的消息不在这个聊天里（没发过、被删了）时，
 * 带 allow_sending_without_reply 就不带引用发出，否则 400。
 * 富文本消息照真的接口收（认哪些块、守哪些上限，见 fake-rich.ts）；普通消息的 entities 只认我们会发的
 * 斜体、加粗、行内代码，超出文字的范围也不认。不认的回 400，和真的 Bot API 拒收一样
 */
export async function startFakeTelegram() {
  const updates: TelegramUpdate[] = [];
  const calls: ApiCall[] = [];
  // getUpdates 的请求体（不进 calls，免得长轮询淹没其他请求）
  const polls: Array<Record<string, unknown>> = [];
  const waiting = new Set<() => void>();
  let nextUpdateId = 1;
  let nextMessageId = 5000;
  // sendMessage、sendRichMessage 依次按这里失败；空了就成功
  const sendFailures: SendFailure[] = [];
  const richFailures: SendFailure[] = [];
  // 为 false 时不认识 sendRichMessage（像旧版的服务端），和别的不认识的方法一样回 404
  let richSupported = true;
  // 为 true 时 getUpdates 一律返回 502（模拟连不上 Telegram）
  let pollsFailing = false;
  // 之后新来的 getUpdates 依次出这样的毛病；空了就正常
  const pollFaults: PollFault[] = [];
  // 上一次 getUpdates 交出了新消息，之后还没有正常回应过：再来的那次是前端的「确认」（见 adapter.ts）
  let confirming = false;
  // setMyCommands、deleteMyCommands 依次这样失败，按 scope 的 type；空了就成功
  const menuFailures = new Map<string, CallFailure[]>();
  // 有时 setMyCommands 等它放行才回应
  let setCommandsHold: Promise<void> | undefined;
  // 可下载的文件：file_id → 内容；在 failingFiles 里的下载时返回 500
  const files = new Map<string, Uint8Array>();
  const failingFiles = new Set<string>();
  // 下载依次这样失败，按 file_id；空了就照上面的
  const downloadFaults = new Map<string, DownloadFault[]>();
  // 下载要等这么久才回应（毫秒），按 file_id
  const fileDelays = new Map<string, number>();
  // 下载等它放行才回应，按 file_id；关闭时都放行
  const fileHolds = new Map<string, { gate: Promise<void>; release: () => void }>();
  // 下载请求的文件路径（地址里的 token 不记）
  const downloads: string[] = [];
  // 发文件的几个方法依次按这里失败（drop 是不回应、断开连接）；空了就成功
  const fileFailures: Array<SendFailure | 'drop' | 'gateway'> = [];
  // 发文件要等它放行才回应；关闭时都放行
  let fileHold: { gate: Promise<void>; release: () => void } | undefined;
  // sendMessage、sendRichMessage 要等这么久才回应（毫秒）
  let sendDelayMs = 0;
  // 每个聊天里现有的消息（推送的、bot 发的；删掉的去掉），按 chat id：什么时候发的（毫秒）、是不是 bot 自己发的
  const existing = new Map<string, Map<number, { at: number; own: boolean }>>();
  const exists = (chatId: string, messageId: number) =>
    existing.get(chatId)?.has(messageId) ?? false;
  const remember = (chatId: string, messageId: number, sent = { at: now(), own: true }) => {
    existing.set(chatId, (existing.get(chatId) ?? new Map()).set(messageId, sent));
  };
  // bot 发出、群里看得到的消息
  const delivered: Delivered[] = [];
  // 编辑过的、删掉的消息（editMessageText、deleteMessage、deleteMessages），按先后
  const edits: Array<{ chatId: string; messageId: number; text: string }> = [];
  const deleted: Array<{ chatId: string; messageId: number }> = [];
  // 每个 Bot API 请求（含 getUpdates）用的是第几条连接：看超时以后换没换新的连接
  const requests: Array<{ method: string; connection: number }> = [];
  const connections = new WeakMap<object, number>();
  let nextConnection = 1;
  // 接下来这么多个这个方法的请求读完请求体以后不回应、也不断开（像连接在半路断了、谁都没发现）
  const hangs = new Map<string, number>();
  // 头像（getChat、getUserProfilePhotos）：群的、人的，按 id；null 是登记过、没有头像
  const chatPhotos = new Map<string, ChatPhotoIds | null>();
  const userPhotos = new Map<string, PhotoSizeIds[] | null>();
  let nextPhoto = 1;
  // 算时限用的时钟（封禁、禁言，消息发出多久了）
  let now = () => Date.now();
  // 分话题的群，按 id
  const forums = new Set<string>();
  // 群里各人的身份（管理成员的几个方法）
  const members = createFakeMembers(fakeBot.id);
  // 上一次 getUpdates 写的 allowed_updates；从来没写过时没有
  let allowedUpdates: ReadonlySet<string> | undefined;
  // 发过的带按钮的消息：chat id:消息 id → 各个按钮。编辑以后照旧留着：对方的客户端可能还没刷新，照样点得出来
  const keyboards = new Map<string, Array<{ text: string; callback_data: string }>>();
  // 点击等着应答的，和应答过的（弹的字，没有时是空应答）
  const unanswered = new Set<string>();
  const answers: Array<{ queryId: string; text?: string }> = [];
  let nextQueryId = 1;
  // 这些方法的请求照常做完，先不回应，等放行；关闭时都放行
  const heldAnswers = new Map<string, { gate: Promise<void>; release: () => void }>();
  // 接下来这个方法的请求依次按这里失败
  const callFailures = new Map<string, CallFailure[]>();

  const server = createServer((request, response) => {
    void handle(request, response);
  });
  server.on('connection', (socket) => connections.set(socket, nextConnection++));

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const file = /^\/file\/bot[^/]+\/files\/(.+)$/.exec(request.url ?? '');
    if (file) return download(decodeURIComponent(file[1]!), response);
    const match = /^\/bot([^/]+)\/(\w+)$/.exec(request.url ?? '');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const contentType = request.headers['content-type'] ?? '';
    const multipart = contentType.startsWith('multipart/form-data')
      ? await parseMultipart(raw, contentType)
      : undefined;
    const body =
      multipart?.fields ??
      (raw.length ? (JSON.parse(raw.toString('utf8')) as Record<string, unknown>) : {});
    if (!match)
      return reply(response, 404, { ok: false, error_code: 404, description: 'Not Found' });
    const [, token, method] = match as unknown as [string, string, string];
    requests.push({ method, connection: connections.get(request.socket) ?? 0 });
    if (method !== 'getUpdates') {
      calls.push({ method, token, body, ...(multipart ? { uploads: multipart.uploads } : {}) });
    }
    const hanging = hangs.get(method) ?? 0;
    if (hanging > 0) {
      hangs.set(method, hanging - 1);
      // 不回应：请求方超时销毁连接时这里什么都不用做；关闭时 closeAllConnections 断开
      return;
    }
    const failure = callFailures.get(method)?.shift();
    if (failure) return failCall(response, failure);
    if (members.has(method)) {
      const answer = members.handle(method, body);
      await heldAnswers.get(method)?.gate;
      if ('failure' in answer) {
        return fail(response, answer.failure.status, answer.failure.description);
      }
      return ok(response, answer.result);
    }
    switch (method) {
      case 'getMe':
        return ok(response, fakeBot);
      case 'getChat': {
        const chatId = String(body.chat_id);
        if (!chatPhotos.has(chatId) && !members.knows(Number(chatId))) {
          return fail(response, 400, 'Bad Request: chat not found');
        }
        const photo = chatPhotos.get(chatId);
        return ok(response, {
          id: Number(chatId),
          type: Number(chatId) < 0 ? 'supergroup' : 'private',
          accent_color_id: 0,
          max_reaction_count: 11,
          accepted_gift_types: {
            unlimited_gifts: true,
            limited_gifts: true,
            unique_gifts: true,
            premium_subscription: true,
          },
          ...(photo ? { photo } : {}),
          ...(forums.has(chatId) ? { is_forum: true } : {}),
        });
      }
      case 'getUserProfilePhotos': {
        const sizes = userPhotos.get(String(body.user_id));
        return ok(
          response,
          sizes ? { total_count: 1, photos: [sizes] } : { total_count: 0, photos: [] },
        );
      }
      case 'answerCallbackQuery': {
        const queryId = String(body.callback_query_id);
        if (!unanswered.delete(queryId)) {
          return fail(
            response,
            400,
            'Bad Request: query is too old and response timeout expired or query ID is invalid',
          );
        }
        const text = body.text as string | undefined;
        if ((text ?? '').length > 200) return fail(response, 400, 'Bad Request: MESSAGE_TOO_LONG');
        answers.push({ queryId, ...(text ? { text } : {}) });
        return ok(response, true);
      }
      case 'deleteWebhook':
      case 'sendChatAction':
        return ok(response, true);
      case 'setMyCommands':
      case 'deleteMyCommands': {
        if (method === 'setMyCommands') await setCommandsHold;
        const { type } = (body.scope ?? { type: 'default' }) as { type: string };
        const failure = menuFailures.get(type)?.shift();
        if (!failure) return ok(response, true);
        return failCall(response, failure);
      }
      case 'getUpdates': {
        polls.push(body);
        if (pollsFailing) {
          return reply(response, 502, { ok: false, error_code: 502, description: 'Bad Gateway' });
        }
        const fault = pollFaults.shift();
        if (fault) await new Promise((resolve) => setTimeout(resolve, fault.ms));
        if (fault?.kind === 'drop') return void request.socket.destroy();
        const waitMs = confirming ? confirmWaitMs : Number(body.timeout ?? 0) * 1000;
        const found = await pending(body, request, waitMs);
        confirming = found.some((update) => update.message);
        return ok(response, found);
      }
      case 'getFile': {
        const fileId = String(body.file_id);
        if (!files.has(fileId)) {
          return reply(response, 400, {
            ok: false,
            error_code: 400,
            description: 'Bad Request: invalid file_id',
          });
        }
        return ok(response, { file_id: fileId, file_path: `files/${fileId}` });
      }
      case 'sendMessage':
        if (sendDelayMs) await new Promise((resolve) => setTimeout(resolve, sendDelayMs));
        return send(response, 'plain', body, heldAnswers.get(method)?.gate);
      case 'sendRichMessage':
        if (!richSupported) return notFound(response);
        if (sendDelayMs) await new Promise((resolve) => setTimeout(resolve, sendDelayMs));
        return send(response, 'rich', body);
      case 'editMessageText': {
        // 只收纯文本的编辑（插件经 ctx.telegram 编辑 bot 发过的消息，ADR-0030）；改 delivered 里那一条的文字
        const chatId = String(body.chat_id);
        const messageId = Number(body.message_id);
        if (!exists(chatId, messageId)) {
          return fail(response, 400, 'Bad Request: message to edit not found');
        }
        const text = String(body.text ?? '');
        if (!text.trim()) return fail(response, 400, 'Bad Request: message text is empty');
        const found = delivered.find(
          (entry) => entry.chatId === chatId && entry.messageId === messageId,
        );
        if (found) {
          Object.assign(found, plainParts(text, undefined), { kind: 'plain' as const });
          delete found.rich;
          delete found.buttons;
        }
        edits.push({ chatId, messageId, text });
        return ok(response, {
          message_id: messageId,
          chat: { id: Number(chatId), type: Number(chatId) < 0 ? 'supergroup' : 'private' },
          date: Math.floor(Date.now() / 1000),
          edit_date: Math.floor(Date.now() / 1000),
          from: fakeBot,
          text,
        });
      }
      case 'deleteMessage': {
        const chatId = String(body.chat_id);
        const messageId = Number(body.message_id);
        if (!exists(chatId, messageId)) {
          return fail(response, 400, 'Bad Request: message to delete not found');
        }
        existing.get(chatId)!.delete(messageId);
        deleted.push({ chatId, messageId });
        return ok(response, true);
      }
      case 'deleteMessages': {
        const refused = deleteMessages(String(body.chat_id), body.message_ids);
        await heldAnswers.get(method)?.gate;
        return refused ? fail(response, 400, `Bad Request: ${refused}`) : ok(response, true);
      }
      case 'sendPhoto':
      case 'sendVideo':
      case 'sendAudio':
      case 'sendAnimation':
      case 'sendDocument':
      case 'sendMediaGroup': {
        await fileHold?.gate;
        const failure = fileFailures.shift();
        // 不回应、断开连接：发送方拿不到状态码（像网络断了）
        if (failure === 'drop') return void request.socket.destroy();
        // 前面的网关回了 502 的网页：不是 JSON
        if (failure === 'gateway') {
          response.writeHead(502, { 'content-type': 'text/html' });
          return void response.end('<html><body><h1>502 Bad Gateway</h1></body></html>');
        }
        if (failure) return fail(response, failure.status, failure.description);
        return sendMedia(response, method, body, multipart?.uploads);
      }
      default:
        return notFound(response);
    }
  }

  /**
   * deleteMessages，返回拒绝的说明。照官方文档：1 到 100 个，找不到的跳过，超过 48 小时的不能删；群里删别人的要有
   * can_delete_messages。夹着一条不能删的就整批不删，和各种说明的字，都没有在真的接口上验证过
   */
  function deleteMessages(chatId: string, ids: unknown): string | undefined {
    if (!Array.isArray(ids) || ids.length === 0) return 'message identifiers are not specified';
    if (ids.length > 100) return 'too many message identifiers specified';
    const chat = existing.get(chatId);
    const found = (ids as number[]).flatMap((id) => {
      const sent = chat?.get(id);
      return sent ? [{ id, ...sent }] : [];
    });
    const bot = members.get(Number(chatId), fakeBot.id);
    const allowed = Number(chatId) > 0 || bot?.can_delete_messages === true;
    if (!allowed && found.some(({ own }) => !own)) return 'not enough rights to delete a message';
    if (found.some(({ at }) => now() - at > 48 * 3_600_000)) return "message can't be deleted";
    for (const { id } of found) {
      chat!.delete(id);
      deleted.push({ chatId, messageId: id });
    }
    return undefined;
  }

  /** sendMessage、sendRichMessage：先看有没有安排好的失败，再看引用，然后发出、记进 delivered */
  function send(
    response: ServerResponse,
    kind: Delivered['kind'],
    body: Record<string, unknown>,
    /** 发出以后等它再回应 */
    held?: Promise<void>,
  ): void {
    const failure = (kind === 'rich' ? richFailures : sendFailures).shift();
    if (failure) return fail(response, failure.status, failure.description);
    const rich = kind === 'rich' ? (body.rich_message as InputRichMessage | undefined) : undefined;
    const rejection = kind === 'rich' ? richRejection(rich) : undefined;
    if (rejection) return fail(response, 400, rejection);
    const entities = body.entities as MessageEntity[] | undefined;
    if (kind === 'plain' && entities !== undefined) {
      const length = String(body.text).length;
      const valid =
        Array.isArray(entities) &&
        entities.every(
          (entity) =>
            ['italic', 'bold', 'code'].includes(entity.type) &&
            Number.isInteger(entity.offset) &&
            Number.isInteger(entity.length) &&
            entity.offset >= 0 &&
            entity.length > 0 &&
            entity.offset + entity.length <= length,
        );
      if (!valid) return fail(response, 400, "Bad Request: can't parse entities");
    }
    const chatId = String(body.chat_id);
    const quoted = body.reply_parameters as
      { message_id: number; allow_sending_without_reply?: boolean } | undefined;
    const replyTo = quoted && exists(chatId, quoted.message_id) ? quoted.message_id : undefined;
    if (quoted && replyTo === undefined && !quoted.allow_sending_without_reply) {
      return fail(response, 400, 'Bad Request: message to be replied not found');
    }
    const markup = body.reply_markup as { inline_keyboard?: unknown } | undefined;
    const buttons = markup && buttonsOf(markup.inline_keyboard);
    if (markup && !buttons) return fail(response, 400, 'Bad Request: BUTTON_DATA_INVALID');
    const threadId =
      body.message_thread_id === undefined ? undefined : Number(body.message_thread_id);
    const seen = rich ? richParts(rich) : plainParts(String(body.text), entities);
    const sent = {
      message_id: nextMessageId++,
      chat: {
        id: Number(body.chat_id),
        type: Number(body.chat_id) < 0 ? 'supergroup' : 'private',
      },
      date: Math.floor(Date.now() / 1000),
      from: fakeBot,
      // 富文本消息没有 text，内容在 rich_message 里
      ...(rich ? { rich_message: rich } : { text: String(body.text) }),
    } as TelegramMessage;
    remember(chatId, sent.message_id);
    if (buttons) keyboards.set(`${chatId}:${sent.message_id}`, buttons);
    delivered.push({
      kind,
      chatId,
      messageId: sent.message_id,
      ...seen,
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(rich ? { rich } : {}),
      ...(entities ? { entities } : {}),
      ...(buttons ? { buttons: buttons.map(({ text }) => text) } : {}),
      ...(buttons && threadId !== undefined ? { threadId } : {}),
    });
    if (held) return void held.then(() => ok(response, sent));
    return ok(response, sent);
  }

  /**
   * 发文件的几个方法（ADR-0024）：只收 multipart（文件要上传，不收 file_id、网址），照真的接口查几样：要上传的
   * 字段在、相册 2 到 10 项、文件和音频只和同类放一组、动图不进相册、说明文字不超过 1024 个字符；引用的规则
   * 同 sendMessage。发出时记进 delivered（一条或一个相册算一条），返回 Message（相册是 Message 的数组）
   */
  function sendMedia(
    response: ServerResponse,
    method: string,
    body: Record<string, unknown>,
    uploads: Upload[] | undefined,
  ): void {
    if (!uploads) return fail(response, 400, 'Bad Request: there is no file in the request');
    const field = (name: string) => uploads.find((upload) => upload.field === name);
    const singles: Record<string, DeliveredMedia['type']> = {
      sendPhoto: 'photo',
      sendVideo: 'video',
      sendAudio: 'audio',
      sendAnimation: 'animation',
      sendDocument: 'document',
    };
    const number = (value: unknown) => (value === undefined ? undefined : Number(value));
    let media: DeliveredMedia[];
    if (method === 'sendMediaGroup') {
      const items = JSON.parse(String(body.media ?? '[]')) as Array<Record<string, unknown>>;
      if (items.length < 2 || items.length > 10) {
        return fail(response, 400, 'Bad Request: wrong number of media in the album');
      }
      const types = new Set(items.map((item) => String(item.type)));
      const mixed =
        types.has('animation') || ((types.has('document') || types.has('audio')) && types.size > 1);
      if (mixed) return fail(response, 400, 'Bad Request: invalid media group');
      media = [];
      for (const item of items) {
        const name = /^attach:\/\/(.+)$/.exec(String(item.media))?.[1];
        const upload = name === undefined ? undefined : field(name);
        if (!upload) return fail(response, 400, 'Bad Request: wrong file identifier');
        media.push(mediaOf(item.type as DeliveredMedia['type'], upload, item));
      }
    } else {
      const type = singles[method]!;
      const upload = field(type);
      if (!upload) return fail(response, 400, `Bad Request: there is no ${type} in the request`);
      media = [
        mediaOf(type, upload, {
          caption: body.caption,
          width: number(body.width),
          height: number(body.height),
          duration: number(body.duration),
          supports_streaming:
            body.supports_streaming === undefined ? undefined : body.supports_streaming === 'true',
        }),
      ];
    }
    if (media.some((item) => [...(item.caption ?? '')].length > 1024)) {
      return fail(response, 400, 'Bad Request: message caption is too long');
    }
    const chatId = String(body.chat_id);
    const quoted =
      body.reply_parameters === undefined
        ? undefined
        : (JSON.parse(String(body.reply_parameters)) as {
            message_id: number;
            allow_sending_without_reply?: boolean;
          });
    const replyTo = quoted && exists(chatId, quoted.message_id) ? quoted.message_id : undefined;
    if (quoted && replyTo === undefined && !quoted.allow_sending_without_reply) {
      return fail(response, 400, 'Bad Request: message to be replied not found');
    }
    const threadId = number(body.message_thread_id);
    const messages = media.map((item) => {
      const sent = {
        message_id: nextMessageId++,
        chat: { id: Number(chatId), type: Number(chatId) < 0 ? 'supergroup' : 'private' },
        date: Math.floor(Date.now() / 1000),
        from: fakeBot,
        ...(item.caption === undefined ? {} : { caption: item.caption }),
      } as TelegramMessage;
      remember(chatId, sent.message_id);
      return sent;
    });
    delivered.push({
      kind: 'media',
      chatId,
      messageId: messages[0]!.message_id,
      text: media.find((item) => item.caption !== undefined)?.caption ?? '',
      ...(replyTo === undefined ? {} : { replyTo }),
      method,
      ...(threadId === undefined ? {} : { threadId }),
      media,
    });
    return ok(response, method === 'sendMediaGroup' ? messages : messages[0]);
  }

  async function download(fileId: string, response: ServerResponse): Promise<void> {
    downloads.push(`files/${fileId}`);
    await fileHolds.get(fileId)?.gate;
    const delay = fileDelays.get(fileId);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const fault = downloadFaults.get(fileId)?.shift();
    if (fault === 'hang') return;
    if (fault === 'drop') return void response.destroy();
    if (fault !== undefined) return void response.writeHead(fault).end();
    const data = files.get(fileId);
    if (!data || failingFiles.has(fileId)) {
      response.writeHead(data ? 500 : 404);
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    response.end(data);
  }

  /** getUpdates：有新更新立即返回，否则等到有更新或过了 waitMs，客户端断开时放弃 */
  async function pending(body: Record<string, unknown>, request: IncomingMessage, waitMs: number) {
    const offset = Number(body.offset ?? 0);
    // 与真的 Bot API 一样：带上 offset 就算确认了它之前的更新，之后不再返回（重启后也不会）
    updates.splice(0, updates.filter((update) => update.update_id < offset).length);
    if (Array.isArray(body.allowed_updates)) {
      allowedUpdates = new Set(body.allowed_updates.map(String));
    }
    const wanted = (update: TelegramUpdate) =>
      !allowedUpdates || Object.keys(update).some((kind) => allowedUpdates!.has(kind));
    const available = () =>
      updates.filter((update) => update.update_id >= offset && wanted(update));
    if (available().length === 0) {
      await new Promise<void>((resolve) => {
        const done = () => {
          waiting.delete(done);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        waiting.add(done);
        request.on('close', done);
      });
    }
    return available();
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    polls,
    downloads,
    /** bot 发出、群里看得到的消息，按发出先后（编辑过的是编辑以后的文字） */
    delivered,
    /** 应答过的点击，按先后：弹给点的人看的字，空应答没有 */
    answers,
    /**
     * 登记群里的一个人（管理成员的几个方法用）：status 是身份，bot 自己是 fakeBot。没登记过的群回 chat not found，没登记过
     * 的人回 user not found
     */
    setMember(
      chatId: number,
      user: TelegramUser,
      status: FakeMember['status'],
      fields: Record<string, unknown> = {},
    ) {
      members.set(chatId, { user, status, ...fields });
    },
    /** 一个人此刻的身份（到了时限的封禁、禁言自己解除） */
    memberOf: (chatId: number, userId: number) => members.get(chatId, userId),
    /** 之后这个方法（sendMessage、deleteMessages、管理成员的四个）的请求照常做完，先不回应，等 releaseAnswers（关闭时也回应） */
    holdAnswers(method: string) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      heldAnswers.set(method, { gate, release: () => release() });
    },
    releaseAnswers() {
      for (const held of heldAnswers.values()) held.release();
      heldAnswers.clear();
    },
    /** 封禁、禁言的时限，消息发出多久了，照这个时钟算（毫秒） */
    useClock(clock: () => number) {
      now = clock;
      members.useClock(clock);
    },
    /** 这个群分话题（getChat 的 is_forum） */
    setForum(chatId: number) {
      forums.add(String(chatId));
    },
    /**
     * from 点了一条消息底下写着 button 的按钮（编辑以后没有按钮了也点得出来，像对方的客户端还没刷新），返回这次点击的
     * id。button 是 { data } 时像改过的客户端：什么消息都能点，带的数据随便填。消息的字、底下的按钮（reply_markup）
     * 照此刻的；inaccessible 时像太久以前的消息，不带内容；sender 是那条消息的发送者，默认是 bot 自己
     */
    click(
      from: TelegramUser,
      chatId: number,
      messageId: number,
      button: string | { data: string },
      {
        inaccessible = false,
        sender = fakeBot,
      }: { inaccessible?: boolean; sender?: TelegramUser } = {},
    ): string {
      const keyboard = keyboards.get(`${chatId}:${messageId}`);
      const data =
        typeof button === 'string'
          ? keyboard?.find(({ text }) => text === button)?.callback_data
          : button.data;
      if (data === undefined) throw new Error(`消息 ${messageId} 没有按钮 ${String(button)}`);
      const queryId = `query-${nextQueryId++}`;
      unanswered.add(queryId);
      const chat = {
        id: chatId,
        type: chatId > 0 ? 'private' : isSupergroupId(chatId) ? 'supergroup' : 'group',
        title: '群',
      };
      const shown = delivered.find(
        (entry) => entry.chatId === String(chatId) && entry.messageId === messageId,
      );
      updates.push({
        update_id: nextUpdateId++,
        callback_query: {
          id: queryId,
          from,
          chat_instance: String(chatId),
          data,
          message: (inaccessible
            ? { message_id: messageId, chat, date: 0 }
            : {
                message_id: messageId,
                chat,
                date: Math.floor(Date.now() / 1000),
                from: sender,
                text: shown?.text,
                ...(shown?.buttons ? { reply_markup: { inline_keyboard: [keyboard] } } : {}),
              }) as TelegramMessage,
        },
      });
      for (const wake of [...waiting]) wake();
      return queryId;
    },
    /** 编辑过的消息（editMessageText），按先后 */
    edits,
    /** 删掉的消息（deleteMessage、deleteMessages），按先后 */
    deleted,
    /** 每个 Bot API 请求（含 getUpdates）的方法和它用的是第几条连接，按收到的先后 */
    requests,
    /**
     * 接下来 count 个这个方法的请求读完请求体以后不回应、也不断开（像连接在代理那一段断了、两头都没发现）。
     * 记照常记（calls、requests），只是没有回音；关闭时断开
     */
    hang(method: string, count = 1) {
      hangs.set(method, (hangs.get(method) ?? 0) + count);
    },
    /** 之后给这种 scope（type）登记、撤掉指令菜单的请求依次这样失败。收到的内容记在 calls 里 */
    failMenus(type: string, ...failures: CallFailure[]) {
      menuFailures.set(type, [...(menuFailures.get(type) ?? []), ...failures]);
    },
    /** 之后的 setMyCommands 先不回应，等调用返回的函数才回应 */
    holdSetCommands(): () => void {
      let release!: () => void;
      setCommandsHold = new Promise<void>((resolve) => (release = resolve));
      return () => {
        setCommandsHold = undefined;
        release();
      };
    },
    /** 推送一批更新（同一次 getUpdates 里返回），返回各自的 message_id */
    push(...messages: Array<Omit<TelegramRaw, 'message_id' | 'date'> & { date?: number }>) {
      const ids = messages.map((message) => {
        const message_id = nextMessageId++;
        const { date = Math.floor(Date.now() / 1000) } = message;
        remember(String(message.chat.id), message_id, { at: date * 1000, own: false });
        updates.push({ update_id: nextUpdateId++, message: { ...message, date, message_id } });
        return message_id;
      });
      for (const wake of [...waiting]) wake();
      return ids;
    },
    /** 推送一条编辑（edited_message），带 edit_date */
    pushEdit(message: Omit<TelegramRaw, 'date'> & { date?: number }) {
      const now = Math.floor(Date.now() / 1000);
      updates.push({
        update_id: nextUpdateId++,
        edited_message: { date: now, edit_date: now, ...message },
      });
      for (const wake of [...waiting]) wake();
    },
    /** 推送一条别的种类的更新（如 my_chat_member），内容原样 */
    pushUpdate(fields: Record<string, unknown>) {
      updates.push({ update_id: nextUpdateId++, ...fields });
      for (const wake of [...waiting]) wake();
    },
    /** 群里删掉一条消息（Bot 收不到删除的通知）：之后引用它就引用不上 */
    deleteMessage(chatId: number, messageId: number) {
      existing.get(String(chatId))?.delete(messageId);
    },
    /** 之后下载这个文件依次这样失败（getFile 照样成功；getFile 的失败用 failCalls） */
    failDownloads(fileId: string, ...faults: DownloadFault[]) {
      downloadFaults.set(fileId, [...(downloadFaults.get(fileId) ?? []), ...faults]);
    },
    /**
     * 登记一个可下载的文件；failing 时 getFile 成功、下载返回 500。再登记一次就好了，failDownloads 安排的也不算了；
     * delayMs 时下载要等这么久才回应
     */
    addFile(fileId: string, data: Uint8Array, { failing = false, delayMs = 0 } = {}) {
      files.set(fileId, data);
      downloadFaults.delete(fileId);
      if (failing) failingFiles.add(fileId);
      else failingFiles.delete(fileId);
      if (delayMs) fileDelays.set(fileId, delayMs);
    },
    /**
     * 群的头像（getChat 的 photo）：photo 给了时群有头像，小图（160×160）的内容是 data、唯一标识是 uniqueId，
     * 大图另有一份；undefined 时群登记过、没有头像。没登记过的聊天 getChat 回 400（chat not found）。
     * 返回小图的 file_id（之后能下载，能 holdFile）
     */
    setChatPhoto(chatId: number, photo: { uniqueId: string; data: Uint8Array } | undefined) {
      if (!photo) {
        chatPhotos.set(String(chatId), null);
        return undefined;
      }
      const small = `chat-photo-${nextPhoto++}`;
      const big = `chat-photo-${nextPhoto++}`;
      files.set(small, photo.data);
      files.set(big, Uint8Array.from([...photo.data, ...new TextEncoder().encode('|big')]));
      chatPhotos.set(String(chatId), {
        small_file_id: small,
        small_file_unique_id: photo.uniqueId,
        big_file_id: big,
        big_file_unique_id: `${photo.uniqueId}-big`,
      });
      return small;
    },
    /**
     * 人的头像（getUserProfilePhotos 的第一张）：photo 给了时有一张，三档（160、320、640），160 那档的内容是 data、
     * 唯一标识是 uniqueId，另两档各有一份；undefined 时没有头像（没登记过的人也是没有）。
     * 返回 160 那档的 file_id（之后能下载，能 holdFile）
     */
    setUserPhoto(userId: number, photo: { uniqueId: string; data: Uint8Array } | undefined) {
      if (!photo) {
        userPhotos.set(String(userId), null);
        return undefined;
      }
      const sizes = [160, 320, 640].map((side): PhotoSizeIds => {
        const fileId = `user-photo-${nextPhoto++}`;
        files.set(
          fileId,
          side === 160
            ? photo.data
            : Uint8Array.from([...photo.data, ...new TextEncoder().encode(`|${side}`)]),
        );
        return {
          file_id: fileId,
          file_unique_id: side === 160 ? photo.uniqueId : `${photo.uniqueId}-${side}`,
          width: side,
          height: side,
          file_size: photo.data.length,
        };
      });
      userPhotos.set(String(userId), sizes);
      return sizes[0]!.file_id;
    },
    /** 之后这个方法的请求依次这样失败（getMe、getChat、getUserProfilePhotos 等） */
    failCalls(method: string, ...failures: CallFailure[]) {
      callFailures.set(method, [...(callFailures.get(method) ?? []), ...failures]);
    },
    /** 放行所有先不回应的下载（见 holdFile） */
    releaseFiles() {
      for (const hold of fileHolds.values()) hold.release();
      fileHolds.clear();
    },
    /** 之后下载这个文件先不回应，等调用返回的函数才回应（关闭时也回应） */
    holdFile(fileId: string): () => void {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const hold = { gate, release: () => release() };
      fileHolds.set(fileId, hold);
      return () => {
        if (fileHolds.get(fileId) === hold) fileHolds.delete(fileId);
        hold.release();
      };
    },
    /**
     * 之后的 getUpdates 一律失败（502），模拟连不上 Telegram；false 时恢复。
     * 打开时正在等的长轮询立即返回（空的），下一次拉取就会失败
     */
    failPolls(failing: boolean) {
      pollsFailing = failing;
      if (failing) for (const wake of [...waiting]) wake();
    },
    /** 之后新来的 getUpdates 依次出这样的毛病；正在等的那次不算 */
    disturbPolls(...faults: PollFault[]) {
      pollFaults.push(...faults);
    },
    /** 之后的 sendMessage 依次以这些状态码失败（说明文字是 Internal Server Error） */
    failSends(...statuses: number[]) {
      sendFailures.push(
        ...statuses.map((status) => ({ status, description: 'Internal Server Error' })),
      );
    },
    /** 之后的 sendRichMessage 依次这样失败 */
    failRichSends(...failures: SendFailure[]) {
      richFailures.push(...failures);
    },
    /**
     * 之后发文件的请求依次这样失败：状态码和说明，'drop'（不回应、断开连接，像网络断了），或者 'gateway'
     * （回 502 的网页，不是 JSON）
     */
    failFileSends(...failures: Array<SendFailure | 'drop' | 'gateway'>) {
      fileFailures.push(...failures);
    },
    /** 之后发文件的请求先不回应，等调用返回的函数才回应（关闭时也回应） */
    holdFileSends(): () => void {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const hold = { gate, release: () => release() };
      fileHold = hold;
      return () => {
        if (fileHold === hold) fileHold = undefined;
        hold.release();
      };
    },
    /** 之后的 sendMessage、sendRichMessage 要等这么久才回应（毫秒）；0 恢复 */
    delaySends(ms: number) {
      sendDelayMs = ms;
    },
    /** 之后不认识 sendRichMessage（像旧版的服务端）：和别的不认识的方法一样回 404 */
    dropRichMessages() {
      richSupported = false;
    },
    /** 等到满足条件的请求出现 */
    async waitFor(predicate: (calls: ApiCall[]) => boolean, timeoutMs = 3000): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(calls)) {
        if (Date.now() > deadline) throw new Error('等待 Telegram 请求超时');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    async close(): Promise<void> {
      for (const wake of [...waiting]) wake();
      for (const hold of fileHolds.values()) hold.release();
      fileHold?.release();
      for (const held of heldAnswers.values()) held.release();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * 确认的那次拉取没有新消息时等多久就返回（毫秒）。真的 Telegram 等它要的 1 秒；几乎每条用例都要等一次确认才开始
 * 回复，照真的等，Telegram 的测试要多花一分多钟
 */
const confirmWaitMs = 20;

const headers: Record<string, number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff, 0xe0],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/webp': [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
  'image/gif': [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  // 动态、视频贴纸的原文件
  'application/x-tgsticker': [0x1f, 0x8b, 0x08],
  'video/webm': [0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d],
};

/** 测试用的「图片」（也造贴纸的原文件）：该类型的文件头，后面跟着「|tag」，用 tagOf 取回 tag */
export function imageBytes(mediaType: string, tag: string): Uint8Array {
  return Uint8Array.from([...headers[mediaType]!, ...new TextEncoder().encode(`|${tag}`)]);
}

/** imageBytes 里的 tag */
export function tagOf(data: Uint8Array): string {
  return new TextDecoder().decode(data).split('|').at(-1)!;
}

/**
 * 普通消息里看到的正文与尾部：末尾被标成斜体的那一段是尾部，它前面的是正文（去掉隔开它们的空行）；
 * 只有尾部的消息正文是空的。没有斜体时整段都是正文
 */
export function plainParts(
  text: string,
  entities: readonly MessageEntity[] | undefined,
): { text: string; footer?: string } {
  const tail = entities?.find(
    (entity) => entity.type === 'italic' && entity.offset + entity.length === text.length,
  );
  if (!tail) return { text };
  return {
    text: text.slice(0, tail.offset).replace(/\n\n$/, ''),
    footer: text.slice(tail.offset),
  };
}

/** 一排按钮（inline_keyboard 只收一排）：每个要有字，带的数据是 1 到 64 字节；不合时 undefined */
function buttonsOf(rows: unknown): Array<{ text: string; callback_data: string }> | undefined {
  if (!Array.isArray(rows) || rows.length !== 1 || !Array.isArray(rows[0])) return undefined;
  const row = rows[0] as Array<{ text?: unknown; callback_data?: unknown }>;
  const valid = row.every(({ text, callback_data: data }) => {
    if (typeof text !== 'string' || !text || typeof data !== 'string') return false;
    const bytes = Buffer.byteLength(data);
    return bytes >= 1 && bytes <= 64;
  });
  return valid ? (row as Array<{ text: string; callback_data: string }>) : undefined;
}

function ok(response: ServerResponse, result: unknown): void {
  reply(response, 200, { ok: true, result });
}

function fail(response: ServerResponse, status: number, description: string): void {
  reply(response, status, { ok: false, error_code: status, description });
}

function failCall(response: ServerResponse, failure: CallFailure): void {
  if ('body' in failure) return reply(response, failure.status, failure.body);
  const { status, description, retryAfter } = failure;
  reply(response, status, {
    ok: false,
    error_code: status,
    description,
    ...(retryAfter === undefined ? {} : { parameters: { retry_after: retryAfter } }),
  });
}

function notFound(response: ServerResponse): void {
  fail(response, 404, 'Not Found');
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** multipart 的请求体：普通字段（字符串）和上传的文件 */
async function parseMultipart(
  raw: Buffer,
  contentType: string,
): Promise<{ fields: Record<string, string>; uploads: Upload[] }> {
  const form = await new Response(new Uint8Array(raw), {
    headers: { 'content-type': contentType },
  }).formData();
  const fields: Record<string, string> = {};
  const uploads: Upload[] = [];
  for (const [field, value] of form.entries()) {
    if (typeof value === 'string') fields[field] = value;
    else {
      uploads.push({
        field,
        filename: value.name,
        mediaType: value.type,
        data: new Uint8Array(await value.arrayBuffer()),
      });
    }
  }
  return { fields, uploads };
}

/** 一个媒体：发法、上传的文件、说明文字和视频、动图的几个字段（有的才写） */
function mediaOf(
  type: DeliveredMedia['type'],
  upload: Upload,
  fields: Record<string, unknown>,
): DeliveredMedia {
  const { caption, width, height, duration, supports_streaming } = fields;
  return {
    type,
    filename: upload.filename,
    mediaType: upload.mediaType,
    data: upload.data,
    ...(caption === undefined ? {} : { caption: String(caption) }),
    ...(width === undefined ? {} : { width: Number(width) }),
    ...(height === undefined ? {} : { height: Number(height) }),
    ...(duration === undefined ? {} : { duration: Number(duration) }),
    ...(supports_streaming === undefined ? {} : { supportsStreaming: Boolean(supports_streaming) }),
  };
}
