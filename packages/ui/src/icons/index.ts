/* @luoli/ui/icons：通用图标，每个是一个 React 组件，画布大小跟着字号（1em），颜色跟着文字（currentColor）。
   - hand.tsx：面板里手写的（四角星、缩小、放大、还原、整理、拖动的把手、播放、暂停）；
   - lucide.tsx：从 Lucide 抄来的（勾、叉、搜索、眼睛、加减、三个点、四个方向的箭头、警告、信息、铅笔、垃圾桶、下载，
     文件的几种样子（文件、文本、表格、代码、压缩包）、音乐、视频、图片、几张图片）。
   部件自己的图标（此刻、会话、对话、设置、今日概况、任务）是面板的，不在这里。入口加载时不碰 DOM。 */
export {
  IconArrange,
  IconGrip,
  IconMax,
  IconMin,
  IconPause,
  IconPlay,
  IconRestore,
  STAR_PATH,
  Star4,
} from './hand';
export {
  IconAlert,
  IconArchive,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconCode,
  IconDownload,
  IconEdit,
  IconEye,
  IconEyeOff,
  IconFile,
  IconFileText,
  IconFilm,
  IconImage,
  IconImages,
  IconInfo,
  IconMinus,
  IconMore,
  IconMusic,
  IconPlus,
  IconSearch,
  IconSheet,
  IconTrash,
  IconX,
} from './lucide';
export type { IconProps } from './hand';
