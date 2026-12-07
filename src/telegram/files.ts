// 往 Telegram 发文件（ADR-0024）：核心服务的两个发送文件的工具准备好、分好组的文件，由 bot 一组一组发出。
// 这里是不依赖 Chat SDK 的部分：一组用哪个方法、表单里有哪些字段（multipart 上传字节，见主仓库
// .grill/send-files/telegram-facts.md 第一节）、发送的状态、失败的分类。表单由适配器拼（adapter.ts 的 postFiles）

/** Telegram 的发法：照片、视频、音频、动图、文件（核心服务照文件的类型和大小算好） */
export type TelegramSendKind = 'photo' | 'video' | 'audio' | 'animation' | 'document';

/** 要发的一个文件：字节、文件名、媒体类型、发法，图片和视频的宽高、视频的时长（有的话） */
export type TelegramUpload = {
  readonly name: string;
  readonly mediaType: string;
  readonly data: Uint8Array;
  readonly send: TelegramSendKind;
  readonly width?: number;
  readonly height?: number;
  /** 秒，可以带小数（发出时取整） */
  readonly duration?: number;
};

/** 一组文件的一次发送：方法、普通的字段（都是字符串）、上传的文件（表单里的字段名、文件名、类型、字节） */
export type FileRequest = {
  method: string;
  fields: Record<string, string>;
  files: Array<{ field: string; filename: string; mediaType: string; data: Uint8Array }>;
};

/** 单独一条的方法和上传字段名 */
const singles: Record<TelegramSendKind, { method: string; field: string }> = {
  photo: { method: 'sendPhoto', field: 'photo' },
  video: { method: 'sendVideo', field: 'video' },
  audio: { method: 'sendAudio', field: 'audio' },
  animation: { method: 'sendAnimation', field: 'animation' },
  document: { method: 'sendDocument', field: 'document' },
};

/** 一组用哪个方法：两个以上是相册（sendMediaGroup），一个照发法 */
export function fileMethod(group: readonly TelegramUpload[]): string {
  return group.length > 1 ? 'sendMediaGroup' : singles[group[0]!.send].method;
}

/**
 * 视频、动图的宽高和时长（视频）：有的才写。时长取整秒；取整以后是 0 的（不到 0.5 秒）不写，由 Telegram 自己读
 */
function mediaSize(file: TelegramUpload): Record<string, number> {
  const duration =
    file.send === 'video' && file.duration !== undefined ? Math.round(file.duration) : 0;
  return {
    ...(file.width !== undefined && file.height !== undefined
      ? { width: file.width, height: file.height }
      : {}),
    ...(duration > 0 ? { duration } : {}),
  };
}

/**
 * 一组文件的请求（不含聊天、话题、引用，那几样由适配器写）：
 * - 一个：照发法用 sendPhoto、sendVideo、sendAudio、sendAnimation、sendDocument，文件放在同名的字段里；
 *   视频带宽高、时长（有的话，取整秒，取整以后是 0 的不写）和 supports_streaming，动图带宽高；
 * - 两个以上：sendMediaGroup，media 是 InputMedia* 的数组（照片、视频、音频、文件；动图不会进组），
 *   每项的 media 是 attach://file{序号}，文件放在 file{序号} 字段里。
 * 说明文字给了才写：单独一条是它的 caption，相册写在第一项上；纯文字，不带 parse_mode。
 * 文件名写在上传那一段的 filename 上，类型照媒体类型
 */
export function fileRequest(group: readonly TelegramUpload[], caption?: string): FileRequest {
  const upload = (field: string, file: TelegramUpload) => ({
    field,
    filename: file.name,
    mediaType: file.mediaType,
    data: file.data,
  });
  if (group.length === 1) {
    const file = group[0]!;
    const { method, field } = singles[file.send];
    const extra = file.send === 'video' || file.send === 'animation' ? mediaSize(file) : {};
    return {
      method,
      fields: {
        ...(caption !== undefined ? { caption } : {}),
        ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, String(value)])),
        ...(file.send === 'video' ? { supports_streaming: 'true' } : {}),
      },
      files: [upload(field, file)],
    };
  }
  const media = group.map((file, index) => ({
    type: file.send,
    media: `attach://file${index}`,
    ...(index === 0 && caption !== undefined ? { caption } : {}),
    ...(file.send === 'video' ? { ...mediaSize(file), supports_streaming: true } : {}),
  }));
  return {
    method: 'sendMediaGroup',
    fields: { media: JSON.stringify(media) },
    files: group.map((file, index) => upload(`file${index}`, file)),
  };
}

/** 发送的状态（sendChatAction 的 action） */
export type ChatAction = 'typing' | 'upload_photo' | 'upload_video' | 'upload_document';

/**
 * 发一组时的状态：照片（或第一项是照片的相册）upload_photo，视频（或第一项是视频的相册）upload_video，
 * 别的（文件、音频、动图）upload_document
 */
export function uploadAction(group: readonly TelegramUpload[]): ChatAction {
  const first = group[0]?.send;
  if (first === 'photo') return 'upload_photo';
  if (first === 'video') return 'upload_video';
  return 'upload_document';
}

/** 一组没发出的原因：Telegram 返回了错误（带 error_code），或者连不上（网络错误、超时等拿不到状态码的） */
export type FileSendFailure = { kind: 'rejected'; status: number } | { kind: 'network' };

/** 发一组文件失败（被中止不算，原样抛出） */
export class FileSendError extends Error {
  constructor(
    readonly failure: FileSendFailure,
    options?: { cause?: unknown },
  ) {
    super(
      failure.kind === 'rejected' ? `Telegram 返回 ${failure.status}` : '连不上 Telegram',
      options,
    );
    this.name = 'FileSendError';
  }
}
