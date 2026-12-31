/* @luoli/ui/chat：聊天内容——Markdown、逐字输出和光标、气泡、思考与工具的过程、正文高亮、图片、打字的三个点。
   样式是单独的一份 @luoli/ui/chat.css（不在总样式 styles.css 里，用的项目在入口另引一次，排在 styles.css 后面）。
   库不认识 AI SDK 的消息：气泡只收这里定义的简单结构（types.ts 的 ChatPart……），由用的项目自己把消息变成它们。
   项目要接上的几处：
   - installBubbleFrame({ busy })：消息变高变矮的补间在大动画（形变）进行时不补，启动时调一次（和 installWheel({ busy }) 同一个做法）；
   - <ChatMentions value={{ name, wakeWords, username }}>：正文里「提到助手」的高亮要认的名字，在根上放一次，不放就不高亮「提到」；
   - ChatBubble 的 live.onRevealed：回复正常完成、最后一个字出现时拿到光标（放特效用）；
   - ChatBubble 的 quotes：气泡最上面的引用行（转发自、回复了哪一条），库只画写好的字，由用的项目算好（types.ts 的 ChatQuote）；
   - ChatPart 的 files 块：她发出的文件（相册、图片、视频、音频、文档卡片、没保存的卡片）。分组、名称、一行类型和大小、地址、没发出去的几行都由用的项目写好
     （types.ts 的 ChatFileGroup、ChatFile），库不认识核心服务的数据，也不算大小。
   - installPicMotion({ held })：动态、视频贴纸什么时候要停（大动画、被整个盖住），条件变了调 refreshPicMotion()；
     复制页面当动画的内容层时调 freezePicMotion(原件, 副本)，不然副本里的画面是空的。
   入口加载时不碰 DOM（node 里能 import）。纯逻辑的另有一个不带组件的入口 @luoli/ui/md。 */
export { ChatBubble, ChatTyping } from './Bubble';
export type { ChatBubbleProps } from './Bubble';
export { installBubbleFrame } from './bubble-frame';
export type { InstallBubbleFrameOptions } from './bubble-frame';
export { ChatTime } from './ChatTime';
export { colorOf } from './colors';
export { FlowText } from './FlowText';
export { Hl } from './Hl';
export { DEFAULT_LABELS } from './labels';
export type { ChatLabels } from './labels';
export { Markdown } from './Markdown';
export { plainPreview } from './markdown';
export { ChatMentionLink, ChatMentions } from './mentions';
export { Pic } from './Pic';
export { freezePicMotion, installPicMotion, refreshPicMotion } from './pic-motion';
export { Term, TermDay, TermResult, TermRow, TermSum, TermTool } from './Term';
export type { TermDayProps, TermKind, TermProps, TermRowProps } from './Term';
export { Cursor, replyFree, Typed } from './Typed';
export { useFlow } from './flow';
export type { CursorShape } from './Typed';
export type { CursorRef } from './Typed';
export type {
  ChatEnded,
  ChatFile,
  ChatFileGroup,
  ChatFileKind,
  ChatImage,
  ChatLive,
  ChatMentionsValue,
  ChatOpenImage,
  ChatOpenRequest,
  ChatPart,
  ChatQuote,
  ChatRole,
  ChatSide,
  MentionLinkProps,
} from './types';
