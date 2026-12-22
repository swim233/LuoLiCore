import { createStore } from '@luoli/ui/store';
import { bus } from '../../model/bus';
import { endComposing } from './composing';
import type { UploadResponse } from '../../../server/types';

/* 网页会话的输入区的状态：每个会话的草稿（文字、待发的图片和上传状态，只存内存）、新对话发出第一句以后的请求 */

/** 一条消息最多这么多张图，每张不超过这么多字节，只收这几种格式（和服务端一致；动图服务端会拒收） */
export const MAX_IMAGES = 10;
export const MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** 待发的一张图片 */
export interface Att {
  id: string;
  file: File;
  /** 预览用的 blob 地址 */
  url: string;
  name: string;
  type: string;
  bytes: number;
  /** ready：还没上传（发送时才传）；uploading；done：已经传上去了；failed：上传失败，error 是原因 */
  state: 'ready' | 'uploading' | 'done' | 'failed';
  error?: string;
  /** 上传成功后文件存储里的引用 */
  ref?: UploadResponse;
}
export interface Draft {
  text: string;
  /** 输入法组词中攒下、还没套到 text 上的改动（见 composing.ts） */
  edits?: ((text: string) => string)[];
  atts: Att[];
  /** 输入框上的提示（超限、上传失败） */
  note?: { text: string; err: boolean };
  /** 正在上传、发出（这时不能再发，框里照常能打字、贴图） */
  sending: boolean;
  /** 发出以后、新消息还没进时间线：输入框（文字框和图片那一行）留着发出前的高度，seq 是这时历史里最大的序号（出现比它大的、用户发的消息就是进来了），见 chatCore 的 holdInput */
  hold?: { seq: number };
}

/** 还没建的新对话的草稿用这个键 */
export const NEW_KEY = '__new__';
export const draftKey = (convId: string | null) => convId ?? NEW_KEY;
export const drafts = new Map<string, Draft>();
export const draftOf = (key: string): Draft => {
  let d = drafts.get(key);
  if (!d) drafts.set(key, (d = { text: '', atts: [], sending: false }));
  return d;
};
/** 草稿变了（文字之外的：图片、上传状态、提示），输入框要重画 */
export const draftChanged = () => bus.emit('chat:draft');

/** 组词结束：攒下的改动套到各份草稿上 */
export function endComposition() {
  if (endComposing(drafts.values())) draftChanged();
}

/**
 * creating：从新对话里发出的那个请求的 id，服务还没回应（不知道会话 id）时，时间线里先显示它；
 *   服务一回应（收下）就选中新建的会话，不等 SSE 把会话推来。回应之前新对话里不能再发。
 * 当前会话是哪个、是不是正在写新对话在 sessions/sessionsState.ts（卡片和全屏共用）
 */
export const chatState = createStore<{ creating: string | null }>({ creating: null });

export function resetChatState() {
  chatState.set({ creating: null });
  endComposing([]);
  for (const d of drafts.values()) for (const a of d.atts) URL.revokeObjectURL(a.url);
  drafts.clear();
}
