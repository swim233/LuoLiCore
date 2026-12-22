import { useAccent } from '@luoli/ui/accent';
import { colorOf } from '@luoli/ui/chat';
import type { ChatOpenImage, ChatOpenRequest } from '@luoli/ui/chat';
import type { ViewerWho } from '@luoli/ui/overlay';
import { useMemo } from 'react';
import type { RefObject } from 'react';
import { useSpeakerAvatar } from './avatars';
import { db } from './db';
import { DETAIL_TEXT, downloadUrl, fileNameOfSrc } from './detail-rules';
import type { Line } from './nowModel';
import { authorOf, textOf } from './parts';
import type { MsgRow } from './types';
import { openViewer } from './viewer';
import type { ViewerSource } from './viewer';
import { useAssistantName, useWebAuthor } from './who';

/* 点开气泡里的图、「此刻」终端里的图：气泡（库的 ChatBubble）交来一组图（ChatOpenRequest），终端是一行里的图；这里补上发图的人、时间、这条消息的文字、下载的地址，交给看图层。
   - 发图的人：群友、网页会话里自己的写名字（Telegram 的带头像，没有图时是首字，同时间线上的一样；网页会话里自己没有头像）；
     她发出的文件写她的名字（金色、没有头像）；工具结果里的图写「洛璃 · 抓取网页」（她的名字加工具的显示名，金色、没有头像）；
   - 消息的文字：这条消息里图片以外的文字；她发出的文件用文件块的说明文字；没有就不出；
   - 下载原图：她发出的文件用发送时的文件名（库给的 download 已经带着），别的用文件存储里的名字；不是文件存储的图（开发模式以外没有）没有下载钮。 */

/** 一条消息的情况：发图的人、时间、文字（hook 里取好，纯函数里用） */
export interface OpenContext {
  rowId: string;
  /** 这条消息是谁的：助手（她）或用户（群友、自己） */
  role: 'user' | 'assistant';
  /** 用户消息的发言人；name 没有时用 fallbackName */
  author?: { id?: string; name?: string };
  fallbackName: string;
  /** 发言人带头像：Telegram 的会话是 true（没有图时首字）；网页、命令行不带 */
  withAvatar: boolean;
  avatarSrc?: string;
  at: number;
  /** 这条消息里图片以外的文字 */
  text: string;
  assistantName: string;
}

const STAR = 'var(--ll-star)';

function whoOf(img: ChatOpenImage, c: OpenContext): ViewerWho {
  // 她发出的文件、工具结果里的图、她的消息里的图：她的名字，金色，没有头像
  if (img.tool) return { name: DETAIL_TEXT.fromTool(c.assistantName, img.tool), color: STAR };
  if (img.name || c.role === 'assistant') return { name: c.assistantName, color: STAR };
  const name = c.author?.name || c.fallbackName;
  const color = colorOf(c.author?.id || name);
  return {
    name,
    color,
    ...(c.withAvatar ? { avatar: { src: c.avatarSrc, color } } : {}),
  };
}

/** 一组图 → 看图层的底子（取详情要用的名字也在里面） */
export function viewerSourcesOf(req: ChatOpenRequest, c: OpenContext): ViewerSource[] {
  return req.images.map((img, i) => {
    const name = fileNameOfSrc(img.src);
    const text = (img.caption ?? c.text).trim();
    return {
      name,
      image: {
        key: `${c.rowId}:${i}`,
        src: img.src,
        width: img.width,
        height: img.height,
        download: img.download ?? (name ? downloadUrl(name) : undefined),
        who: whoOf(img, c),
        at: c.at,
        ...(text ? { text } : {}),
      },
    };
  });
}

/** 「此刻」终端的一行里的图 → 看图层的底子。一组就是这一行的图：群友的一条消息，或一次工具调用 */
export function lineSourcesOf(
  line: Pick<Line, 'id' | 'kind' | 'name' | 'uid' | 'at' | 'text' | 'toolName' | 'images'>,
  c: Pick<OpenContext, 'fallbackName' | 'withAvatar' | 'avatarSrc' | 'assistantName'>,
): ViewerSource[] {
  const tool = line.kind === 'tool' ? line.toolName || '工具' : undefined;
  const images = (line.images ?? []).map((img) => ({ ...img, ...(tool ? { tool } : {}) }));
  return viewerSourcesOf(
    { images, index: 0, thumb: () => null },
    {
      ...c,
      rowId: line.id,
      role: tool ? 'assistant' : 'user',
      author: { id: line.uid ?? undefined, name: line.name },
      at: line.at,
      // 工具行的 text 不是消息的文字
      text: tool ? '' : (line.text ?? ''),
    },
  );
}

/** 两处开看图层都要的：名字、头像、部件色。authorId 是发图的群友；platform 是会话的平台 */
function useOpenEnv(platform: string | undefined, authorId: string | undefined) {
  const accent = useAccent();
  const assistantName = useAssistantName();
  const fallbackName = useWebAuthor();
  const avatarSrc = useSpeakerAvatar(platform, authorId);
  const withAvatar = platform === 'telegram';
  return useMemo(
    () => ({ accent, who: { assistantName, fallbackName, withAvatar, avatarSrc } }),
    [accent, assistantName, fallbackName, withAvatar, avatarSrc],
  );
}

/** 气泡的 onOpenImage：给了历史里的一条消息才能点开（正在逐字出的回复还没有写进历史，先不能点）。platform 是会话的平台 */
export function useImageOpener(row: MsgRow | undefined, platform: string | undefined) {
  const author = row ? authorOf(row) : undefined;
  const env = useOpenEnv(platform, author?.id);
  return useMemo(() => {
    if (!row) return undefined;
    return (req: ChatOpenRequest) => {
      const sources = viewerSourcesOf(req, {
        ...env.who,
        rowId: row.id,
        role: row.role,
        author,
        at: Date.parse(row.createdAt),
        text: textOf(row),
      });
      openViewer({ sources, index: req.index, getThumb: req.thumb, accent: env.accent });
    };
    // author 是 row 的一部分，换行才换
  }, [row, env]);
}

/** 终端一行里的小图写在 data-ll-open 上的记号 */
export const lineImageMark = (line: Line, index: number) => `${line.id}:${index}`;

/** 「此刻」终端的一行：返回点开第几张图的函数。root 是这个终端自己的滚动区：同一张图在别处也可能有，
    收回时只在点的这一处找小图（虚拟列表卸掉了就没有，看图层改成淡出） */
export function useLineImageOpener(
  line: Line,
  convId: string,
  root: RefObject<HTMLElement | null>,
) {
  // 只有群友发的图要取头像
  const authorId =
    line.kind === 'user' && line.images?.length ? (line.uid ?? undefined) : undefined;
  const env = useOpenEnv(db.conv(convId)?.platform, authorId);
  return (index: number) =>
    openViewer({
      sources: lineSourcesOf(line, env.who),
      index,
      accent: env.accent,
      getThumb: (i) =>
        root.current?.querySelector<HTMLElement>(`[data-ll-open="${lineImageMark(line, i)}"]`) ??
        null,
    });
}
