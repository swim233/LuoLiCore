import type { FileCategory } from '../../core/index.js';
import type { TelegramSend } from './ui.js';

export type { TelegramSend } from './ui.js';

// 发送文件的两个工具准备好的文件（ADR-0024）：网址下载、检查过的，或她写的文本文件；worker 的两个保存工具也用这一套。
// 还没有投递，也没有存进文件存储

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
  /** 图片（含动图）、视频（MP4、MOV）的宽高（像素），读得出时有；视频是显示的宽高（转过 90 度的已经对调） */
  readonly width?: number;
  readonly height?: number;
  /** MP4、MOV 的时长（秒，精确到毫秒）；读不出、别的类型没有 */
  readonly duration?: number;
  readonly send: TelegramSend;
  /**
   * 网址下载的：她给的网址（去掉首尾空白、补上协议以后的写法）；worker 存的：编号（`#5e1b90`）；她写的文本文件没有
   */
  readonly url?: string;
};

/** worker 存的一个文件（见 saved-files.ts），不含内容。ref 是编号，不带 # */
export type SavedFile = Omit<PreparedFile, 'index' | 'data' | 'url'> & { readonly ref: string };

/** 没准备成的一个网址（或编号） */
export type FailedUrl = {
  /** 在她给的列表里的位置（从 0 数） */
  readonly index: number;
  /** 她给的网址（去掉首尾空白；补得上协议时是补上以后的写法），或编号（`#5e1b90`） */
  readonly url: string;
  /** 原因，见 download.ts 的 downloadReasons */
  readonly reason: string;
};

/** 网址的准备结果：准备好的和没准备成的，各按她给的先后 */
export type UrlPreparation = {
  readonly files: PreparedFile[];
  readonly failed: FailedUrl[];
};
