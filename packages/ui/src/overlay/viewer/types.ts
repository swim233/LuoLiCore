/* 看图层（ImageViewer）的数据形状。库不认识面板的消息、文件存储和服务的接口：写什么字、取什么数都由用的地方算好交进来。 */

/** 一张图的描述：写好了有原文；还排着或正在写（pending）；写不出（failed）。不给这一项就是不在写描述的范围里，整块不出 */
export type ViewerDescription =
  { state: 'done'; text: string } | { state: 'pending' } | { state: 'failed' };

/** 发图的人：名字一定有；avatar 给了就画头像（有图用图，没图或加载失败是名字的第一个字加颜色），不给就没有头像（她发出的图、工具结果里的图） */
export interface ViewerWho {
  name: string;
  /** 名字的颜色（任何 CSS 颜色，也可以是 var(…)）；不给是第一档字色 */
  color?: string;
  avatar?: {
    src?: string;
    /** 没有图时首字和圈的颜色（同 Avatar 的 color） */
    color?: string;
  };
}

/** 一张图。换了一张图（key 变了）就回到「适合窗口」 */
export interface ViewerImage {
  /** 稳定的标识：同一条消息里每张图一个；翻页、描述换上时认它 */
  key: string;
  /** 显示的地址（原图） */
  src: string;
  /** 原图的宽高（像素）：知道时打开动画的起点不用等加载；不给时读图自己的宽高 */
  width?: number;
  height?: number;
  /** 下载原图的地址（作为附件）；不给就没有「下载原图」钮 */
  download?: string;
  who?: ViewerWho;
  /** 时间（毫秒时间戳或 Date）：用库的 Time（带钟点，悬停看完整的时间） */
  at?: number | Date;
  /** 这条消息里图片以外的文字（纯文字）；不给就没有这一块 */
  text?: string;
  /** 一行「尺寸和大小」，如「1280 × 960 · 245 KB」：用的地方写好，库不算大小；不给就没有这一行 */
  meta?: string;
  /** 描述；不给整块不出。开着时换了（pending → done）当场换上 */
  description?: ViewerDescription;
}

/** 看图层里写死的字（读屏的名字和悬停说明也在内）：中文默认值，用的地方按需换 */
export interface ViewerLabels {
  /** 看图层整体的读屏名字（role="dialog" 的 aria-label） */
  dialog: string;
  copyImage: string;
  downloadImage: string;
  close: string;
  prev: string;
  next: string;
  /** 「2 / 5」 */
  counter: (index: number, total: number) => string;
  /** 描述那一块的小标题；三种状态的字 */
  description: string;
  descriptionPending: string;
  descriptionFailed: string;
  /** 长了的文字、描述点开、收起 */
  expand: string;
  collapse: string;
  /** 提示条 */
  copied: string;
  copyFailed: string;
  /** 图读不到时那一格 */
  imageLost: string;
}

export interface ImageViewerProps {
  open: boolean;
  /** 想开、想关（Esc、点图和信息以外的暗处、「关闭」钮）时调；控制权在用的地方 */
  onOpenChange: (open: boolean) => void;
  /** 一组图（同一条消息里的）；只有一张时没有翻页 */
  items: readonly ViewerImage[];
  /** 现在看的是第几张 */
  index: number;
  onIndexChange: (index: number) => void;
  /**
   * 第 index 张图的小图此刻在页面上的元素：打开时图从它的位置和大小放大出来，关闭时缩回它此刻的位置，关了焦点回到它。
   * 返回 null、元素已经不在页面上（滚走、被删）时，打开和关闭都改成淡入淡出。打开和关闭时各调一次（关闭时 index 是此刻看的那张）
   */
  getThumb?: (index: number) => HTMLElement | null;
  /** 「复制图片」钮：不给时看浏览器能不能写剪贴板图片（安全上下文、有 ClipboardItem），不能就不出；给 false 一律不出 */
  copyImage?: boolean;
  /** 看图层画在哪个元素里（Portal 的挂载点）；不给是 <body>，整页。要放进展示页的舞台这样的小地方时给，铺满的是它 */
  container?: HTMLElement | null;
  /** 打开时焦点进看图层、关了回到小图，默认 true；写 false 时焦点哪也不去（展示页的自动演示用，免得抢走页面上正在用的焦点） */
  autoFocus?: boolean;
  labels?: Partial<ViewerLabels>;
}
