import {
  imageMark,
  isSupportedImageType,
  linkText,
  stickerPlaceholder,
  unreadableImage,
  withLinks,
  type AppendFile,
  type AppendInput,
  type ForwardOrigin,
  type MissingImage,
  type ReplyLink,
  type ReplyTarget,
} from '../core/index.js';
import { withoutPlainFooter } from './footer.js';
import {
  load,
  loadReceived,
  type Attempts,
  type FailedImage,
  type ImageRef,
  type LateFile,
  type LoadedImage,
  type Loader,
} from './images.js';
import { linksInQuote, readButtons, readText, type LinkedText } from './links.js';
import {
  displayName,
  repliesToTopicStart,
  senderOf,
  usernameOf,
  type TelegramRaw,
} from './message.js';
import { readRichMessage, readRichTexts, type ReceivedRich } from './rich-received.js';
import { withoutRichFooter } from './rich.js';
import {
  audioPlaceholder,
  duration,
  filePlaceholder,
  gifPlaceholder,
  videoPlaceholder,
  voicePlaceholder,
} from './placeholder.js';

type PhotoSize = NonNullable<TelegramRaw['photo']>[number];

/**
 * 一条 Telegram 消息的内容：图片、占位文字（不能交给模型的内容）、正文（文字或说明文字，和里面的链接）、消息底下带网址的
 * 按钮（一排一排的）。
 * 富文本消息是 rich：要下载的照片，和按各张照片的占位拼出文字的办法（照片在文字里有自己的位置）；
 * 转换出了错时只有占位「[不支持的消息]」，错误在 richError 里（只给日志）
 */
export type Item = {
  image?: ImageRef;
  placeholder?: string;
  body?: LinkedText;
  buttons?: ReplyLink[][];
  rich?: RichItem;
  richError?: { error: unknown };
};

/**
 * 富文本消息里的照片和文字：images 按照片在文字里出现的顺序，要下载的是前 maxRichPhotos 张有尺寸的，
 * 别的为 undefined；text(i => 占位) 拼出文字，linked 拼出没写上网址的文字和里面的链接
 */
export type RichItem = { images: Array<ImageRef | undefined> } & Pick<
  ReceivedRich,
  'text' | 'linked'
>;

// 占位文字。照片、静态贴纸下载到的内容不是图片时记核心的 unreadableImage（「[图片无法读取]」）；富文本消息里照片的占位
// （交给模型的、没下载的、编辑后的）和被回复的内容里的图片都写核心的 imageMark（「[图片]」），动态、视频贴纸写核心的
// stickerPlaceholder（「[贴纸 😂]」）：核心按它们把被回复的图的描述换到那里
const unsupported = '[不支持的消息]';

/** 一条富文本消息里最多交给模型看几张照片，多出来的只记占位 */
const maxRichPhotos = 10;

/** 照片取长边不超过它的最大一档 */
const maxPhotoSide = 1280;
/** 图片文件（document）超过它就只记占位 */
export const maxImageDocumentBytes = 10 * 1024 * 1024;
// 入群、退群、置顶等服务消息：不记录（改群名由前端另行处理）
const serviceKeys = [
  'new_chat_members',
  'left_chat_member',
  'new_chat_title',
  'new_chat_photo',
  'delete_chat_photo',
  'group_chat_created',
  'supergroup_chat_created',
  'channel_chat_created',
  'message_auto_delete_timer_changed',
  'migrate_to_chat_id',
  'migrate_from_chat_id',
  'pinned_message',
  'forum_topic_created',
  'forum_topic_edited',
  'forum_topic_closed',
  'forum_topic_reopened',
  'general_forum_topic_hidden',
  'general_forum_topic_unhidden',
  'video_chat_scheduled',
  'video_chat_started',
  'video_chat_ended',
  'video_chat_participants_invited',
  'boost_added',
  'chat_background_set',
  'write_access_allowed',
  'users_shared',
  'chat_shared',
];

/** 服务消息（入群、退群、改群名、换群头像、置顶等），不是谁说的话 */
export function isServiceMessage(raw: TelegramRaw): boolean {
  return serviceKeys.some((key) => key in raw);
}

/** 一条消息的内容；服务消息返回 undefined */
function describe(raw: TelegramRaw): Item | undefined {
  const item = describeMessage(raw);
  const buttons = item ? readButtons(raw.reply_markup) : [];
  return buttons.length > 0 ? { ...item, buttons } : item;
}

/** 一条消息的内容，不带消息底下的按钮 */
function describeMessage(raw: TelegramRaw): Item | undefined {
  const rich = readRich(raw);
  if (rich) return describeRich(rich);
  const body =
    typeof raw.text === 'string'
      ? readText(raw.text, raw.entities)
      : typeof raw.caption === 'string'
        ? readText(raw.caption, raw.caption_entities)
        : undefined;
  const content = describeContent(raw);
  if (content === undefined) {
    if (body !== undefined) return { body };
    return isServiceMessage(raw) ? undefined : { placeholder: unsupported };
  }
  return { ...content, body };
}

/** 正文记进历史的写法：链接写上网址 */
const bodyText = (item: Item | undefined) =>
  item?.body && withLinks(item.body.text, item.body.links);

/** 消息底下的按钮记进历史的写法，接在正文后面：一排一行，同一排的空格隔开 */
const buttonLines = (item: Item | undefined) =>
  (item?.buttons ?? []).map((row) => row.map(({ text, url }) => linkText(text, url)).join(' '));

/**
 * 富文本消息（rich_message）读出来的内容：转成的文字、照片、被提到的人；转换出了错时是 error。
 * 不是富文本消息时为 undefined
 */
export function readRich(
  raw: TelegramRaw,
): { content: ReceivedRich } | { error: unknown } | undefined {
  if (raw.rich_message === undefined) return undefined;
  try {
    return { content: readRichMessage(raw.rich_message) };
  } catch (error) {
    return { error };
  }
}

/**
 * 富文本消息：前 maxRichPhotos 张照片（取长边不超过 maxPhotoSide 的那一档）要下载。
 * 没有字、也没有照片的，转换出错的，记成「[不支持的消息]」
 */
function describeRich(rich: { content: ReceivedRich } | { error: unknown }): Item {
  if ('error' in rich) return { placeholder: unsupported, richError: { error: rich.error } };
  const { content } = rich;
  if (content.photos.length === 0 && !content.text(() => '').trim()) {
    return { placeholder: unsupported };
  }
  let downloads = 0;
  const images = content.photos.map((sizes): ImageRef | undefined => {
    if (sizes.length === 0 || downloads >= maxRichPhotos) return undefined;
    downloads += 1;
    const photo = selectPhoto(sizes);
    return {
      kind: 'photo',
      fileId: photo.file_id,
      mediaType: 'image/jpeg',
      size: photo.file_size,
      fallback: unreadableImage,
    };
  });
  return { rich: { images, text: content.text, linked: content.linked } };
}

/** 文字以外的部分：图片或占位；没有文字以外的内容时返回 undefined */
function describeContent(raw: TelegramRaw): Omit<Item, 'body'> | undefined {
  if (raw.photo?.length) {
    const photo = selectPhoto(raw.photo);
    return {
      image: {
        kind: 'photo',
        fileId: photo.file_id,
        mediaType: 'image/jpeg',
        size: photo.file_size,
        fallback: unreadableImage,
      },
    };
  }
  if (raw.sticker) {
    const { sticker } = raw;
    const emoji = sticker.emoji ? { emoji: sticker.emoji } : {};
    if (!sticker.is_animated && !sticker.is_video) {
      return {
        image: {
          kind: 'sticker',
          fileId: sticker.file_id,
          ...uniqueIdOf(sticker.file_unique_id),
          mediaType: 'image/webp',
          size: sticker.file_size,
          fallback: unreadableImage,
          ...emoji,
        },
      };
    }
    // 动态（.tgs）、视频（.webm）贴纸
    const placeholder = stickerPlaceholder(sticker.emoji);
    const thumbnail = thumbnailOf(sticker.thumbnail);
    if (!thumbnail) return { placeholder };
    const motion = {
      fileId: sticker.file_id,
      ...uniqueIdOf(sticker.file_unique_id),
      mediaType: sticker.is_video ? 'video/webm' : 'application/x-tgsticker',
      size: sticker.file_size,
    };
    return { image: { kind: 'sticker', ...thumbnail, fallback: placeholder, motion, ...emoji } };
  }
  // 动图同时带着 document，先看它
  if (raw.animation) return { placeholder: gifPlaceholder };
  if (raw.document) {
    const { document } = raw;
    const mediaType = document.mime_type;
    const fitsSize = (document.file_size ?? 0) <= maxImageDocumentBytes;
    const placeholder = filePlaceholder(document.file_name);
    if (mediaType && isSupportedImageType(mediaType) && fitsSize) {
      return {
        image: {
          kind: 'document',
          fileId: document.file_id,
          mediaType,
          size: document.file_size,
          fallback: placeholder,
        },
      };
    }
    return { placeholder };
  }
  if (raw.video) return { placeholder: videoPlaceholder(raw.video.duration) };
  if (raw.video_note) return { placeholder: `[视频消息 ${duration(raw.video_note.duration)}]` };
  if (raw.voice) return { placeholder: voicePlaceholder(raw.voice.duration) };
  if (raw.audio) return { placeholder: audioPlaceholder(raw.audio.title, raw.audio.file_name) };
  if (raw.location || raw.venue) return { placeholder: '[位置]' };
  if (raw.contact) {
    return { placeholder: `[联系人 ${displayName(raw.contact)}]` };
  }
  if (raw.poll) return { placeholder: `[投票 ${raw.poll.question}]` };
  return undefined;
}

/** 贴纸的缩略图（PhotoSize，外面来的数据）：文件和大小；没有、长得不对时没有 */
function thumbnailOf(
  thumbnail: unknown,
): Pick<ImageRef, 'fileId' | 'uniqueId' | 'size'> | undefined {
  if (!isRecord(thumbnail)) return undefined;
  const { file_id: fileId, file_unique_id: uniqueId, file_size: size } = thumbnail;
  if (typeof fileId !== 'string' || !fileId) return undefined;
  return { fileId, ...uniqueIdOf(uniqueId), ...(typeof size === 'number' ? { size } : {}) };
}

/** file_unique_id 放成一项，没有时是空的 */
function uniqueIdOf(value: unknown): { uniqueId?: string } {
  return typeof value === 'string' && value ? { uniqueId: value } : {};
}

/** 一张贴纸要下载的（连同原文件）；不是贴纸、没有能用的缩略图时没有 */
export function stickerOf(raw: TelegramRaw): ImageRef | undefined {
  return raw.sticker && describeContent(raw)?.image;
}

/** 长边不超过 maxPhotoSide 的最大一档；都超过时取最小的一档 */
function selectPhoto(sizes: PhotoSize[]): PhotoSize {
  const side = (size: PhotoSize) => Math.max(size.width, size.height);
  const bySide = [...sizes].sort((a, b) => side(a) - side(b));
  return bySide.filter((size) => side(size) <= maxPhotoSide).at(-1) ?? bySide[0]!;
}

/** 核心的输入，和没下载到、后台接着试的几个文件 */
export type ReceivedInput = Omit<AppendInput, 'files'> & {
  files: LoadedImage[];
  late?: Array<{ file: LateFile; attempts: Attempts }>;
};

/**
 * 一条消息（或一组相册）记成核心的输入：占位文字与正文各占一行（占位在前），图片下载后作为附件，
 * 几张图片同时下载，附件照原来的顺序。
 * 正文里藏着的链接写上网址，消息底下带网址的按钮接在正文后面（见 links.ts）。
 * 相册按原顺序合成一条，正文取有说明文字的那一条，发言人、时间与消息 id 取第一条；每张图另记它来自哪一条
 * （platformMessageId），全部各条的 id 记在 albumMessageIds（没有图的几条也在）。
 * 转发的来源取第一条的，被回复的消息取第一条带着回复信息的（见 forwardOf、replyOf；bot 是 bot 自己的
 * 身份，认出回复的是不是它的消息）。被回复的是别人的照片、贴纸时，另给核心一个现下载它的办法
 * （downloadReplied，核心在会话里找不到那条时才用，见 repliedDownload）。
 * 下载失败的图片记成「[图片下载失败]」；下载到的内容与声明的类型不符（伪造或损坏）时不作为图片，
 * 记成它的 fallback 占位。动态、视频贴纸用静态的缩略图，两种失败都记「[贴纸 😂]」。贴纸的附件标明是贴纸，连同它
 * 自带的 emoji（有时才有）、动态和视频贴纸的原文件（下载到了才有，没有时图照收）。富文本消息是转出来的文字，照片在
 * 文字里自己的位置上，失败的照片那里换成对应的占位；转换出错的报告给 onRichUnreadable。
 * 下载失败、再试可能会好的，missing 告诉核心缺的是第几张、占位在哪里，late 是后台要接着下载的（见 images.ts）。
 * 全是服务消息或没有发送者时返回 undefined
 */
export async function toAppendInput(
  raws: TelegramRaw[],
  loader: Loader & {
    /** 富文本消息转换出错（这条记成「[不支持的消息]」） */
    onRichUnreadable?: (error: unknown) => void;
    /** bot 自己的身份（id 拿到之前为空）：认出被回复的是不是它的消息 */
    bot?: { id?: string };
  },
): Promise<ReceivedInput | undefined> {
  const [first] = raws;
  // 发言人取第一条的（见 senderOf：代发的群、频道是它自己）；没有发送者（from）时照旧不记录
  const author = first?.from && senderOf(first);
  if (!first || !author) return undefined;
  const items = raws.map(describe);
  if (items.every((item) => item === undefined)) return undefined;

  // 几张图片同时下载（ADR-0020）；附件和占位照原来的顺序排
  const loading = items.map((item) => ({
    image: item?.image && loadReceived(item.image, loader),
    rich: item?.rich?.images.map((image) => image && load(image, loader, { late: true })),
  }));
  const loaded = await Promise.all(
    loading.map(async ({ image, rich }) => ({
      image: await image,
      rich: rich && (await Promise.all(rich)),
    })),
  );

  const lines: string[] = [];
  const files: LoadedImage[] = [];
  const missing: MissingImage[] = [];
  const late: NonNullable<ReceivedInput['late']> = [];
  /** 下一行从正文的哪里起 */
  const lineStart = () => lines.map((line) => `${line}\n`).join('').length;
  for (const [index, item] of items.entries()) {
    const { image, rich } = loaded[index]!;
    if (item?.richError) loader.onRichUnreadable?.(item.richError.error);
    if (item?.placeholder) lines.push(item.placeholder);
    // 相册：每张图记下它来自哪一条
    const source = raws.length > 1 ? { platformMessageId: String(raws[index]!.message_id) } : {};
    /** 没下载到、后台接着试的：下载到的、要补的都算在内，它是第几张 */
    const later = (
      ref: ImageRef,
      { placeholder, attempts }: FailedImage,
      where: Pick<MissingImage, 'offset' | 'mark'>,
    ) => {
      if (!attempts) return;
      const at = files.length + missing.length;
      missing.push({ at, placeholder, ...where });
      late.push({ file: { kind: 'image', at, image: ref, ...source }, attempts });
    };
    if (item?.image && image) {
      const { image: got, motionAttempts } = image;
      if ('placeholder' in got) {
        later(item.image, got, { offset: lineStart() });
        lines.push(got.placeholder);
      } else {
        files.push({ ...got, ...source });
        const { motion } = item.image;
        if (motion && motionAttempts) {
          late.push({ file: { kind: 'motion', motion }, attempts: motionAttempts });
        }
      }
    }
    if (item?.rich && rich) {
      const { images, text } = item.rich;
      // 附件的顺序和文字里占位的顺序一致（照片在文字里出现的顺序）
      const marks = rich.map((one) => (one && 'placeholder' in one ? one.placeholder : imageMark));
      const write = (all: string[]) => text((at) => all[at] ?? imageMark);
      const written = write(marks);
      for (const [at, one] of rich.entries()) {
        if (!one) continue;
        if (!('placeholder' in one)) {
          files.push({ ...one, ...source });
          continue;
        }
        // 占位从哪里起：换成正文里不会有的字再拼一遍，从哪里开始不一样就是哪里
        const probe = write(marks.with(at, '\0'));
        let offset = 0;
        while (written[offset] === probe[offset]) offset += 1;
        later(images[at]!, one, { offset: lineStart() + offset, mark: imageMark });
      }
      lines.push(written);
    }
  }
  const body = items.map(bodyText).find(Boolean);
  if (body) lines.push(body);
  lines.push(...items.flatMap(buttonLines));

  const forward = forwardOf(first);
  const replying = raws
    .map((raw) => ({ raw, target: replyOf(raw, loader.bot ?? {}) }))
    .find(({ target }) => target !== undefined);
  const replyTo = replying?.target;
  const downloadReplied = replying && repliedDownload(replying.raw, replying.target!, loader);
  return {
    author,
    text: lines.join('\n'),
    files,
    createdAt: new Date(first.date * 1000).toISOString(),
    platformMessageId: String(first.message_id),
    ...(raws.length > 1
      ? { albumMessageIds: raws.map(({ message_id }) => String(message_id)) }
      : {}),
    ...(forward ? { forward } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(downloadReplied ? { downloadReplied } : {}),
    ...(missing.length > 0 ? { missing } : {}),
    ...(late.length > 0 ? { late } : {}),
  };
}

/**
 * 现下载被回复的图（交给核心的 downloadReplied）：同一个聊天里的、别人的消息（不是 bot 自己的）带着照片（取长边不超过
 * maxPhotoSide 的那一档）或贴纸（连同 emoji；动态、视频贴纸是缩略图）时才有；图片文件、富文本消息里的照片、没有
 * 缩略图的贴纸不管。下载照收图片的时限和做法（失败、不是图片时报告给 loader），失败时给空的，后台也不补：它不在会话里，
 * 没有地方放。贴纸的原文件不下载：面板不显示被回复的图
 */
function repliedDownload(
  raw: TelegramRaw,
  target: ReplyTarget,
  loader: Loader,
): (() => Promise<AppendFile[]>) | undefined {
  if (target.assistant || target.platformMessageId === undefined) return undefined;
  const replied = raw.reply_to_message;
  if (!isRecord(replied)) return undefined;
  let image: ImageRef | undefined;
  try {
    image = describeContent(replied as TelegramRaw)?.image;
  } catch {
    // 外面来的数据长得不对：当没有图
    return undefined;
  }
  if (!image || image.kind === 'document') return undefined;
  const found = image;
  return async () => {
    const loaded = await load(found, loader, { late: false });
    return 'placeholder' in loaded ? [] : [loaded];
  };
}

/* ---- 转发的来源、被回复的消息（ADR-0020） ----
   forward_origin、quote、external_reply、reply_to_message 是外面来的数据，适配器的类型里多半没有：
   每一处都先看有没有、是不是想要的样子，读不出来就当没有，这条消息照普通消息记录。
   字段照 Bot API 的文档：MessageOrigin（user、hidden_user、chat、channel 四种，都带 date）、
   TextQuote（text）、ExternalReplyInfo（origin）。不读旧版的 forward_from、forward_from_chat 等 */

/** 外面来的数据：是不是一个对象 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Telegram 的时间（Unix 秒）换成 ISO；不是能用的数时没有 */
function isoOf(seconds: unknown): string | undefined {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return undefined;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** 一个用户（User）：显示名和 id；缺 id、取不到名字（缺、只有空白）时没有 */
function userOf(user: unknown): { name: string; uid: string } | undefined {
  if (!isRecord(user) || typeof user.first_name !== 'string') return undefined;
  if (typeof user.id !== 'number' && typeof user.id !== 'string') return undefined;
  const lastName = typeof user.last_name === 'string' ? user.last_name : undefined;
  const name = displayName({ first_name: user.first_name, last_name: lastName });
  return name.trim() ? { name, uid: String(user.id) } : undefined;
}

/** 一个聊天（Chat）的标题和种类；取不到标题（缺、只有空白）时没有 */
function chatOf(chat: unknown): { title: string; type: unknown } | undefined {
  if (!isRecord(chat) || typeof chat.title !== 'string' || !chat.title.trim()) return undefined;
  return { title: chat.title, type: chat.type };
}

/** 带 @ 的用户名（见 usernameOf）放成一项，展开进来源、被回复者里；没有时是空的 */
function usernameField(username: string | undefined): { username?: string } {
  return username === undefined ? {} : { username };
}

/**
 * 消息的来源（MessageOrigin）：
 * - user：名称是显示名，种类 user，uid 是用户 id，用户名是这个用户的；
 * - hidden_user：名称是 sender_user_name，种类 user，没有 uid、用户名；
 * - chat：名称是 sender_chat 的标题，sender_chat 是频道时种类 channel，否则 group，用户名是这个群、
 *   频道的（公开的才有）；
 * - channel：名称是 chat 的标题，种类 channel，用户名是这个频道的。
 * 时间都取 date。认不出的种类、取不到名称或时间的没有
 */
function originOf(origin: unknown): ForwardOrigin | undefined {
  if (!isRecord(origin)) return undefined;
  const createdAt = isoOf(origin.date);
  if (createdAt === undefined) return undefined;
  let found: Omit<ForwardOrigin, 'createdAt'> | undefined;
  switch (origin.type) {
    case 'user': {
      const user = userOf(origin.sender_user);
      found = user && {
        name: user.name,
        type: 'user',
        uid: user.uid,
        ...usernameField(usernameOf(origin.sender_user)),
      };
      break;
    }
    case 'hidden_user':
      found =
        typeof origin.sender_user_name === 'string'
          ? { name: origin.sender_user_name, type: 'user' }
          : undefined;
      break;
    case 'chat': {
      const chat = chatOf(origin.sender_chat);
      found = chat && {
        name: chat.title,
        type: chat.type === 'channel' ? 'channel' : 'group',
        ...usernameField(usernameOf(origin.sender_chat)),
      };
      break;
    }
    case 'channel': {
      const chat = chatOf(origin.chat);
      found = chat && {
        name: chat.title,
        type: 'channel',
        ...usernameField(usernameOf(origin.chat)),
      };
      break;
    }
  }
  if (!found?.name.trim()) return undefined;
  return { ...found, createdAt };
}

/**
 * 转发的消息：原消息的来源（forward_origin，见 originOf）。不是转发、读不出来时没有。
 * 转发的是 bot 自己以前发的消息时照普通用户写（名称是 bot 的显示名，uid 是 bot 的 id）
 */
function forwardOf(raw: TelegramRaw): ForwardOrigin | undefined {
  return originOf(raw.forward_origin);
}

/**
 * 回复了某条消息：被回复的那一条。
 * - 同一个聊天里（reply_to_message）：被回复者是那条消息的发言人（见 senderOf：代发的群、频道是它的标题和
 *   chat id，否则是发送者的显示名和用户 id），和那条消息记进历史时的一样；是 bot 自己时标成助手自己的
 *   消息。时间取那条消息的 date。内容是对方引用的那一段（见 quoteOf），没有时是那条消息记录时会写成的
 *   文字（见 contentOf）；bot 自己的消息先去掉用量的尾部（尾部不是她说的话，也不进会话历史）。
 *   内容里只有字，藏着的链接和按钮另给（links），带不带网址由核心定；引用了一段时只有引用里的那几个。
 *   论坛话题里「回复」话题第一条的不算。
 * - 另一处的消息（external_reply）：被回复者照 origin 取（见 originOf），来源是 bot 自己时标成助手自己的
 *   消息；时间取 origin 的 date；内容只有引用的那一段。在别的聊天里时标明；同一个聊天里别的话题（chat
 *   就是这个聊天）不算别的聊天。
 * 用户名（带 @）跟着被回复者取：同一个聊天里照发言人的，别的聊天里照来源的；被回复的是 bot 自己的消息时
 * 不带。取不到被回复者的名称时没有。内容的整理（一行、最多 100 个字）由核心做。
 * 同一个聊天里的另记被回复消息的 message_id（核心在当前段里认出那条，开着图片的描述时那条里的图给原图）；
 * 外部回复不记
 */
export function replyOf(raw: TelegramRaw, bot: { id?: string }): ReplyTarget | undefined {
  const quote = quoteOf(raw.quote);
  const replied = raw.reply_to_message;
  if (isRecord(replied)) {
    if (repliesToTopicStart(raw)) return undefined;
    // 和那条消息记进历史时的发言人一样（见 senderOf）：reply_to、reply_uid 对得上它的 from、uid
    const sender = senderOf(replied);
    if (!sender?.name.trim()) return undefined;
    const assistant = bot.id !== undefined && sender.id === bot.id;
    const createdAt = isoOf(replied.date);
    const content = quote
      ? quotedContent(quote, replied)
      : assistant
        ? ownContent(replied)
        : contentOf(replied);
    const id = replied.message_id;
    return {
      name: sender.name,
      uid: sender.id,
      // 被回复的是 bot 自己的消息时不带用户名
      ...usernameField(assistant ? undefined : sender.username),
      ...(assistant ? { assistant: true as const } : {}),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...contentFields(content),
      ...(typeof id === 'number' && Number.isInteger(id) ? { platformMessageId: String(id) } : {}),
    };
  }
  if (!isRecord(raw.external_reply)) return undefined;
  const origin = originOf(raw.external_reply.origin);
  if (!origin) return undefined;
  const assistant = origin.uid !== undefined && origin.uid === bot.id;
  const { chat } = raw.external_reply;
  const sameChat =
    isRecord(chat) &&
    (typeof chat.id === 'number' || typeof chat.id === 'string') &&
    String(chat.id) === String(raw.chat.id);
  return {
    name: origin.name,
    ...(origin.uid === undefined ? {} : { uid: origin.uid }),
    ...usernameField(assistant ? undefined : origin.username),
    ...(assistant ? { assistant: true as const } : {}),
    createdAt: origin.createdAt,
    ...contentFields(quote),
    ...(sameChat ? {} : { external: true as const }),
  };
}

/** 被回复的内容：没写上网址的文字，和里面的链接、按钮 */
type RepliedContent = { text: string; links: ReplyLink[] };

/** 被回复的内容放成 ReplyTarget 的两项，空的不带 */
function contentFields(content: RepliedContent | undefined): Pick<ReplyTarget, 'text' | 'links'> {
  return {
    ...(content?.text ? { text: content.text } : {}),
    ...(content?.links.length ? { links: content.links } : {}),
  };
}

/** 对方引用的那一段，position 是它在被回复的那条里的大概位置 */
type Quote = LinkedText & { position: unknown };

/**
 * 对方引用的那一段（TextQuote）：text；从富文本消息里选的一段 text 可能是空的，选的那段在 rich_texts 里
 * （Array of RichText），转成文字（见 readRichTexts）。都没有字时没有
 */
function quoteOf(quote: unknown): Quote | undefined {
  if (!isRecord(quote)) return undefined;
  const { position } = quote;
  if (typeof quote.text === 'string' && quote.text.trim()) {
    return { text: quote.text, links: [], position };
  }
  try {
    const rich = readRichTexts(quote.rich_texts);
    return rich.text.trim() ? { ...rich, position } : undefined;
  } catch {
    // 套得太深等病态的输入：当没有引用
    return undefined;
  }
}

/** 引用的那一段和它里面的链接：引用自己没带链接时从被回复的那条里取（见 linksInQuote） */
function quotedContent(quote: Quote, replied: TelegramRaw): RepliedContent {
  if (quote.links.length > 0) return quote;
  const item = describeSafely(replied);
  const source = item?.rich ? item.rich.linked(() => imageMark) : item?.body;
  return {
    text: quote.text,
    links: source ? linksInQuote(source, quote.text, quote.position) : [],
  };
}

/**
 * bot 自己发出的一条消息的内容（见 contentOf），先去掉挂在末尾的用量尾部：富文本消息去掉 footerBlocks
 * 那两块（rich.ts 的 withoutRichFooter），普通消息去掉斜体的那一行（footer.ts 的 withoutPlainFooter）。
 * 认不出尾部时原样；去掉以后什么都不剩（尾部单独成一条）时没有
 */
function ownContent(raw: TelegramRaw): RepliedContent | undefined {
  const rich: unknown = raw.rich_message;
  if (isRecord(rich) && Array.isArray(rich.blocks)) {
    const blocks = withoutRichFooter(rich.blocks);
    if (blocks.length === 0) return undefined;
    return contentOf({
      ...raw,
      rich_message: { ...rich, blocks } as TelegramRaw['rich_message'],
    });
  }
  if (typeof raw.text === 'string') {
    return contentOf({ ...raw, text: withoutPlainFooter(raw.text, raw.entities) });
  }
  return contentOf(raw);
}

/**
 * 一条消息记录时会写成的文字，不下载，不写网址（链接、按钮另给）：占位、图片（写「[图片]」，动态、视频贴纸写
 * 「[贴纸 😂]」）、正文各占一行；富文本消息是转出来的文字，照片的位置写「[图片]」。服务消息、读不出来的没有
 */
function contentOf(raw: TelegramRaw): RepliedContent | undefined {
  const item = describeSafely(raw);
  if (!item) return undefined;
  const buttons = item.buttons?.flat() ?? [];
  if (item.rich) {
    const { text, links } = item.rich.linked(() => imageMark);
    return { text, links: [...links, ...buttons] };
  }
  const mark = item.image && (item.image.motion ? item.image.fallback : imageMark);
  const { text, links } = item.body ?? { text: '', links: [] };
  const front = [item.placeholder, mark].filter(Boolean);
  const shift = front.map((line) => `${line}\n`).join('').length;
  return {
    text: [...front, text].filter(Boolean).join('\n'),
    links: [
      ...links.map(({ at: [start, end], ...link }) => ({
        ...link,
        at: [start + shift, end + shift] as [number, number],
      })),
      ...buttons,
    ],
  };
}

/** 同 describe；外面来的数据长得不对时当没有内容 */
function describeSafely(raw: TelegramRaw): Item | undefined {
  try {
    return describe(raw);
  } catch {
    return undefined;
  }
}

/**
 * 编辑后的正文：占位与新的文字或说明文字，链接、按钮的写法同收到时；图片不变，不重新下载。动态、视频贴纸的占位不在
 * 里面（存下的那条可能有图，见 editedWithoutImages）。富文本消息是新转出来的文字，照片的位置一律写「[图片]」；转换出错的
 * 报告给 onRichUnreadable
 */
export function editedText(
  raw: TelegramRaw,
  { onRichUnreadable }: { onRichUnreadable?: (error: unknown) => void } = {},
): string {
  const item = describe(raw);
  if (item?.richError) onRichUnreadable?.(item.richError.error);
  const placeholder = editedWithoutImages(raw) === undefined ? item?.placeholder : undefined;
  const body = item?.rich ? item.rich.text(() => imageMark) : bodyText(item);
  return [placeholder, body, ...buttonLines(item)].filter(Boolean).join('\n');
}

/**
 * 编辑了一条消息，存下的那条没有图片、新的正文（editedText）又是空的时写的正文：动态、视频贴纸的占位（缩略图没下载到
 * 的、以前收的只有占位）。Telegram 有时没人改也报编辑，不留着它的话占位会被清掉。别的消息没有
 */
export function editedWithoutImages(raw: TelegramRaw): string | undefined {
  const { sticker } = raw;
  return sticker?.is_animated || sticker?.is_video ? stickerPlaceholder(sticker.emoji) : undefined;
}
