import type { TelegramSend } from './types.js';

// 分组（ADR-0024，两个工具共用）：照 Telegram 的规矩，一组是一次发送

/** 放进哪一组：照片和视频同一组（相册），文件一组，音频一组；动图没有组，各自单独一条 */
function groupOf(send: TelegramSend): 'media' | 'document' | 'audio' | undefined {
  if (send === 'photo' || send === 'video') return 'media';
  if (send === 'animation') return undefined;
  return send;
}

/**
 * 把准备好的文件（按先后）分成几组：照片和视频一组，文件一组，音频一组，动图各自一组。组按各自第一个文件出现的
 * 先后排，组里照原来的先后。一组只有一个文件时是单独发的一条（不是相册）。输入最多 10 个，一组不会超过 10 个。
 * 例：[图片 a, PDF b, 图片 c, GIF d, MP3 e] → [a, c]、[b]、[d]、[e]
 */
export function groupFiles<FILE extends { readonly send: TelegramSend }>(
  files: readonly FILE[],
): FILE[][] {
  const groups: FILE[][] = [];
  const open = new Map<string, FILE[]>();
  for (const file of files) {
    const key = groupOf(file.send);
    if (key === undefined) {
      groups.push([file]);
      continue;
    }
    let group = open.get(key);
    if (!group) {
      group = [];
      open.set(key, group);
      groups.push(group);
    }
    group.push(file);
  }
  return groups;
}
