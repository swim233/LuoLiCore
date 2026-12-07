// 发送文件的两个工具给界面的数据（ADR-0024）：只有类型，面板经 src/server/types.ts 引（import type），所以这里
// 不引任何别的模块（网页的 tsconfig 也要检查它）。存在工具结果的 ui 里（核心的 StoredToolContent.ui），随回复流
// 里工具结果的那一段出去，从不发给模型。面板靠它画发出的文件；种类、格式、大小的字由核心服务算好放在里面
// （describe.ts），面板不另写规则

/** 种类：图片、动图（GIF）、视频、音频、文档（PDF、Office、OpenDocument、文本）、压缩包 */
export type FileKind = 'image' | 'animation' | 'video' | 'audio' | 'document' | 'archive';

/**
 * Telegram 的发法：照片、视频、音频、动图、文件，各用对应的接口。照片和视频能放进同一个相册，文件只和文件、
 * 音频只和音频放一组，动图各自单独一条（见 group.ts）
 */
export type TelegramSend = 'photo' | 'video' | 'audio' | 'animation' | 'document';

/** 一次调用发出的文件 */
export type SentFilesUi = {
  /** 认这份数据用 */
  type: 'luoli-sent-files';
  /** 说明文字（去掉了首尾空白）；没填时没有。显示在第一组下面 */
  caption?: string;
  /** 发出的各组，照发送的先后；一组是一次发送。至少一组（一个都没发出时整次以错误结束，没有这份数据） */
  groups: SentFileGroup[];
  /** 没发出的网址，照她给的先后（send_file 部分失败时有）；send_text_file 总是空的（失败时整次以错误结束） */
  failed: SentFileFailure[];
};

/**
 * 一组：album 是相册（照片和视频，2 到 10 个）；documents 是一组文件（2 到 10 个）；audio 是一组音频（2 到 10 个）；
 * single 是单独的一个（什么种类都可能，动图总是单独的）
 */
export type SentFileGroup = {
  kind: 'album' | 'documents' | 'audio' | 'single';
  /** 组里的文件，照她给的先后 */
  files: SentFile[];
};

/** 发出的一个文件 */
export type SentFile = {
  /** 种类：图片、动图（GIF）、视频、音频、文档（PDF、Office、OpenDocument、文本）、压缩包 */
  kind: FileKind;
  /** 文件名（整理过，扩展名和类型对得上） */
  name: string;
  /** 媒体类型 */
  mediaType: string;
  /** 格式的写法，如「PDF」「Word」「OpenDocument 表格」（她写的文本文件照扩展名：Markdown、TXT、CSV、JSON、HTML） */
  format: string;
  /** 字节数 */
  bytes: number;
  /** 大小的写法，如「860 B」「3.2 KB」「220 KB」「12.4 MB」 */
  size: string;
  /** 宽高（像素）：图片（含动图）、视频（MP4、MOV），读得出时有；视频是显示的宽高（竖拍的是竖的） */
  width?: number;
  height?: number;
  /** MP4、MOV 的时长（秒，精确到毫秒）；读不出、别的类型没有 */
  duration?: number;
  /** Telegram 的发法（网页会话里也照样算出，面板可以照它排） */
  send: TelegramSend;
  /** 网页会话：文件存储里的 `luoli-file:` 地址。Telegram 会话里没有（文件不存，面板显示「未保存」） */
  file?: string;
};

/** 没发出的一个网址 */
export type SentFileFailure = {
  /** 她给的网址（去掉首尾空白；补得上协议时是补上以后的写法） */
  url: string;
  /** 原因：发给模型的那一句，如「下载失败（HTTP 404）」「保存失败」 */
  reason: string;
};
