import type { FileCategory } from '../../core/index.js';

// 发送文件的两个工具准备好的文件（ADR-0024）：网址下载、检查过的，或她写的文本文件。还没有投递，也没有存进文件存储

/**
 * Telegram 的发法：照片、视频、音频、动图、文件，各用对应的接口。照片和视频能放进同一个相册，文件只和文件、
 * 音频只和音频放一组，动图各自单独一条（见 group.ts）
 */
export type TelegramSend = 'photo' | 'video' | 'audio' | 'animation' | 'document';

/** 准备好的一个文件 */
export type PreparedFile = {
  /** 在她给的列表里的位置（从 0 数）：网址的第几个、文本文件的第几个 */
  readonly index: number;
  /** 文件名：整理过，扩展名和类型对得上（她写的文本文件用她给的扩展名） */
  readonly name: string;
  /** 媒体类型，类型表（核心的 fileTypes）里的写法 */
  readonly mediaType: string;
  readonly category: FileCategory;
  /** 字节数 */
  readonly bytes: number;
  readonly data: Uint8Array;
  /** 图片的宽高（像素）；读不出时没有 */
  readonly width?: number;
  readonly height?: number;
  /** MP4、MOV 的时长（秒，精确到毫秒）；读不出、别的类型没有 */
  readonly duration?: number;
  readonly send: TelegramSend;
  /** 网址下载的：她给的网址（去掉首尾空白、补上协议以后的写法）；她写的文本文件没有 */
  readonly url?: string;
};

/** 没准备成的一个网址 */
export type FailedUrl = {
  /** 在她给的列表里的位置（从 0 数） */
  readonly index: number;
  /** 她给的网址（去掉首尾空白；补得上协议时是补上以后的写法） */
  readonly url: string;
  /** 原因，见 download.ts 的 downloadReasons */
  readonly reason: string;
};

/** 网址的准备结果：准备好的和没准备成的，各按她给的先后 */
export type UrlPreparation = {
  readonly files: PreparedFile[];
  readonly failed: FailedUrl[];
};
