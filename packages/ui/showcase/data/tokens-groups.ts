/* 「变量」页里的分组：每个变量属于哪一组、按什么样子摆。名字要和 tokens.css 对得上——
   页面上运行时会从样式表里读出 @layer ll.tokens 的全部变量，和这里对一遍（sections/Tokens.tsx、lib/token-diff.ts）：
   tokens.css 里有、这里没登记的，自动出现在最后一个「还没分组」的组里；这里登记了、tokens.css 里没有的（名字写错、变量删了），
   那一格标红。两种情况控制台都会 console.error 一次。 */

/** 样子：color 色块（垫棋盘格和页面底）；fill 一整块背景（渐变、多层）；shadow 阴影；font 字体样例；
 *  text 只显示值；length 一条长度；number 只显示值；time 时长；curve 曲线；z 层级 */
export type Kind =
  'color' | 'fill' | 'shadow' | 'font' | 'text' | 'length' | 'number' | 'time' | 'curve' | 'z';

export interface TokenItem {
  name: string;
  kind: Kind;
  /** 用在哪（短语） */
  note?: string;
  /** fill 垫在哪种底上看：page 页面底（默认），lit 光面的底（半透明的气泡要垫在窗口的底上才看得出） */
  stage?: 'page' | 'lit';
  /** shadow 画在哪个变量当底的块上（阴影要有块才看得到）：变量名，默认是页面上最浅的一档 */
  base?: string;
}
export interface TokenGroup {
  id: string;
  title: string;
  items: TokenItem[];
}

const c = (name: string, note?: string): TokenItem => ({
  name: `--ll-${name}`,
  kind: 'color',
  note,
});
const f = (name: string, note?: string, stage: 'page' | 'lit' = 'page'): TokenItem => ({
  name: `--ll-${name}`,
  kind: 'fill',
  note,
  stage,
});
const s = (name: string, note?: string, base?: string): TokenItem => ({
  name: `--ll-${name}`,
  kind: 'shadow',
  note,
  base,
});
const t = (name: string, kind: Kind, note?: string): TokenItem => ({
  name: `--ll-${name}`,
  kind,
  note,
});

export const TOKEN_GROUPS: TokenGroup[] = [
  {
    id: 'page',
    title: '页面',
    items: [c('bg', '页面底'), c('bg-glow', '页面右上、左侧的两团辉光')],
  },
  {
    id: 'text',
    title: '文字四档',
    items: [
      c('fg', '主要文字'),
      c('fg-2', '次要文字'),
      c('fg-3', '三级文字、没选中的标签'),
      c('fg-dim', '最淡：时间、说明'),
    ],
  },
  {
    id: 'accent',
    title: '强调色',
    items: [
      c('accent', '强调色：点中的、能操作的；窗口里可以换，见下面的演示'),
      c('on-accent', '压在强调色上的字（不跟着换）'),
      c('accent-soft', '强调色的淡底'),
      c('state', '状态色：条件成立、未保存、正在请求这类「现在是什么情况」；默认同强调色'),
    ],
  },
  {
    id: 'star',
    title: '点睛色',
    items: [
      c('star', '点睛色'),
      c('on-star', '压在点睛色上的字'),
      c('star-pale', '偏白的一档'),
      c('star-deep', '偏深的一档'),
      c('star-dust', '星尘的颜色'),
      c('star-glow', '点睛色的光晕'),
    ],
  },
  {
    id: 'status',
    title: '状态色',
    items: [
      c('ok', '成功'),
      c('danger', '出错'),
      c('danger-pale', '出错的浅色字'),
      c('danger-glow', '出错的光晕'),
      c('danger-soft', '出错的淡底：危险按钮'),
      c('danger-tint', '表单控件出错时输入框的底'),
      c('warning', '重试中'),
    ],
  },
  {
    id: 'misc',
    title: '黑白、遮罩和别的',
    items: [
      c('white'),
      c('black'),
      c('mask', '只用于遮罩的不透明部分'),
      c('quote', '引用的竖线、徽记里的 z'),
      c('tool', '调用工具的颜色'),
      c('scrollbar', '滚动条的颜色'),
    ],
  },
  {
    id: 'line',
    title: '线',
    items: [c('line', '分隔线、嵌进去的面和输入区的细线'), c('line-hi', '亮一档')],
  },
  {
    id: 'ctl',
    title: '控件的底',
    items: [
      c('ctl-bg', '平时'),
      c('ctl-bg-hover', '悬停'),
      c('raised', '抬起的一层：顶栏的标签、终端里洛璃和工具的行的底'),
      c('ctl-bg-on', '选中'),
      c('ctl-line', '默认按钮的细线'),
      c('item-bg-on', '选中的一项：列表行、设置行、标签页、侧栏的项'),
      t(
        'item-on-mix',
        'text',
        '选中的一项的底占强调色的几成；不在窗口里的地方从别的颜色算同样的底用它',
      ),
      t('disabled-opacity', 'number', '禁用时的不透明度'),
    ],
  },
  {
    id: 'inset',
    title: '嵌进去的面和格子',
    items: [
      c('inset-bg', '底'),
      c('inset-line', '输入框、选择框的细边'),
      c('cell-bg', '格子的底'),
      c('cell-bg-hover', '格子悬停时的底'),
      c('cell-line', '格子的细线'),
    ],
  },
  {
    id: 'glass',
    title: '玻璃',
    items: [
      c('glass-bg', '底'),
      t('glass-blur', 'text', '背后的模糊'),
      s('glass-edge', '边光和外阴影', '--ll-glass-bg'),
      c('shadow-color', '小件的投影色：toast、文件播放条的滑块'),
    ],
  },
  {
    id: 'window',
    title: '窗口',
    items: [
      c('sweep-hi', '流光的亮头'),
      c('glide-glow', '悬停高亮：底光，由中心往外第一段'),
      c('glide-glow-mid', '悬停高亮：底光，中间一段'),
      c('glide-glow-far', '悬停高亮：底光，最外一段'),
      c('glide-rim', '悬停高亮：边光，由中心往外第一段'),
      c('glide-rim-mid', '悬停高亮：边光，中间一段'),
      c('glide-rim-far', '悬停高亮：边光，最外一段'),
      c('side-bg', '全屏会话左边的列表暗一档'),
      c('pane-tint', '窗格上下渐变的底'),
    ],
  },
  {
    id: 'lit',
    title: '光面',
    items: [
      c('lit-base', '底色：平的'),
      s('lit-shadow', '窗口的外阴影', '--ll-lit-base'),
      t('lit-halo-ring', 'text', '亮边：外面一圈里光的颜色占几成'),
      t('lit-halo-ring-in', 'text', '入场：外面一圈'),
      t('lit-halo-glow', 'text', '亮边：外面光晕里光的颜色占几成'),
      t('lit-halo-glow-in', 'text', '入场：外面光晕'),
      t('lit-line-top-hue', 'text', '亮边：里面上沿一道'),
      t('lit-line-top-hue-in', 'text', '入场：里面上沿一道'),
      t('lit-line-ring-hue', 'text', '亮边：里面四周一圈'),
      t('lit-line-ring-hue-in', 'text', '入场：里面四周一圈'),
      t('lit-bright', 'number', '光的亮度系数'),
      t('lit-rest', 'number', '平时的整层不透明度'),
      t('lit-grow', 'number', '入场：光放大的倍数'),
      t('lit-grain', 'text', '抖动的贴图（启动时画好）'),
      t('lit-grain-size', 'length', '抖动的贴图显示的大小'),
      t('lit-ease-in', 'curve', '入场'),
      t('lit-ease-out', 'curve', '退场：带回弹'),
      t('lit-dur-grow-in', 'time', '入场：光放大'),
      t('lit-dur-fade-in', 'time', '入场：光变亮'),
      t('lit-dur-grow-out', 'time', '退场：光缩回'),
      t('lit-dur-fade-out', 'time', '退场：光变暗'),
      t('lit-dur-line', 'time', '细线换样子'),
      t('lit-dim-glow', 'number', '暗着：光的亮度（相对平时）'),
      t('lit-dur-dim', 'time', '暗着：光暗下去、亮回来'),
      c('lit-dim-hue', '暗着：点和亮边的灰'),
      c('dialog-hue', '对话框：没传颜色时光的颜色'),
    ],
  },
  {
    id: 'bubble',
    title: '气泡',
    items: [
      f('bubble-other-bg', '群友的底', 'lit'),
      c('bubble-other-fg', '群友的字'),
      c('bubble-self-bg', '自己的底（定值，不跟强调色变）'),
      c('bubble-self-fg', '自己的字'),
      c('bubble-self-fg-2', '自己的气泡里次要的字'),
      c('bubble-self-fg-3', '自己的气泡里说明的字、最淡的字'),
      c('bubble-self-link', '自己的气泡里的链接、@'),
      c('bubble-self-edge', '自己的气泡的边'),
      f('bubble-assistant-bg', '助手的底', 'lit'),
      c('bubble-assistant-fg', '助手的字'),
      c('bubble-assistant-fg-2', '助手的气泡里次要的字'),
      c('bubble-assistant-fg-3', '助手的气泡里说明的字'),
      c('bubble-assistant-fg-dim', '助手的气泡里最淡的字（「已中止」）'),
      c('bubble-assistant-link', '助手的气泡里的链接、@'),
      c('bubble-code-inline', '行内代码的底'),
      c('bubble-code-block', '代码块的底'),
    ],
  },
  {
    id: 'who',
    title: '每人一色',
    items: Array.from({ length: 10 }, (_, i) => c(`who-${i}`)),
  },
  {
    id: 'file',
    title: '她发出的文件',
    items: [
      c('file-pdf', 'PDF 的图标和底色'),
      c('file-word', 'Word 的图标和底色'),
      c('file-sheet', '表格的图标和底色'),
      c('file-slide', '幻灯片的图标和底色'),
      c('file-zip', '压缩包的图标和底色'),
      c('file-text', '文本的图标和底色'),
      c('file-audio', '音频的图标和底色'),
      c('file-video', '视频的图标和底色'),
      c('file-image', '图片的图标和底色'),
      c('media-btn-bg', '图片、视频上的下载钮、关闭钮、时长标签的底'),
      c('media-dl-bg-hover', '下载钮悬停'),
      c('media-close-bg-hover', '关闭钮悬停'),
      c('media-play-bg', '播放钮的底'),
      c('media-play-bg-hover', '播放钮悬停'),
    ],
  },
  {
    id: 'font',
    title: '字体',
    items: [
      t('font-ui', 'font', '界面'),
      t(
        'font-mono',
        'font',
        '等宽：终端的时间、代码、读数；中文用 JetBrains Maple Mono（装了才有）',
      ),
      t('font-mono-ui', 'font', '等宽的英文数字加界面字的中文：终端的名字、输入框、编辑框、小读数'),
    ],
  },
  {
    id: 'motion',
    title: '动画',
    items: [
      t('ease-out', 'curve', '出现、进入、到位'),
      t('dur-hover', 'time', '悬停：按钮的底色和边框'),
      t('dur-card', 'time', '卡片的边框、阴影、发光'),
      t('dur-glide', 'time', '悬停高亮滑到另一行'),
      t('dur-glide-in', 'time', '悬停高亮淡入'),
      t('dur-glide-out', 'time', '悬停高亮淡出'),
      t('dur-blur-in', 'time', '窗格的模糊淡入'),
    ],
  },
  {
    id: 'z',
    title: '层级',
    items: [
      t('z-popover', 'z', '弹出框、下拉菜单'),
      t('z-dialog', 'z', '对话框'),
      t('z-toast', 'z', 'toast'),
      t('z-tooltip', 'z', '提示气泡'),
    ],
  },
  {
    id: 'overlay',
    title: '浮层',
    items: [
      t('dur-pop-in', 'time', '弹出框、菜单：出现'),
      t('dur-pop-out', 'time', '弹出框、菜单：消失'),
      t('dur-tip', 'time', '提示气泡：出现和消失'),
      t('dur-dim', 'time', '对话框的遮罩：淡入淡出'),
      t('dur-dialog-in', 'time', '对话框：出现'),
      t('dur-dialog-out', 'time', '对话框：消失'),
      t('dur-toast', 'time', 'toast：出现和消失'),
      t('dur-grow-in', 'time', '长开：面长大'),
      t('dur-grow-content-in', 'time', '长开：内容出来'),
      t('dur-grow-out', 'time', '长开：关时面缩回钮'),
      t('dur-grow-content-out', 'time', '长开：关时内容淡掉'),
      t('dur-grow-tint', 'time', '长开：起点的颜色过渡'),
      c('dim', '对话框后面的遮罩'),
      c('tip-bg', '提示气泡的底'),
      t('toast-bottom', 'length', 'toast 离底边的距离'),
    ],
  },
  {
    id: 'scale',
    title: '刻度和专用值',
    items: [
      ...['xs', 'sm', 'md', 'lg', 'xl'].map((n) => t(`text-${n}`, 'length')),
      ...[2, 4, 6, 8, 10, 12, 14, 16, 20, 24].map((n) => t(`space-${n}`, 'length')),
      ...['xs', 'sm', 'md', 'lg', 'xl', 'full', 'window'].map((n) => t(`radius-${n}`, 'length')),
      t('bubble-text', 'length', '气泡的字号（专用）'),
      t('bubble-leading', 'number', '气泡的行高（专用）'),
      t('bubble-radius', 'length', '气泡的圆角（专用）'),
      t('bubble-radius-tail', 'length', '气泡靠近说话人的下角（专用）'),
      t('radius-lit', 'length', '光面的圆角（专用）'),
      t('bubble-blur', 'text', '气泡的毛玻璃（专用）'),
      t('text-figure', 'length', '今日概况数字格里的数字（专用）'),
      t('text-figure-lg', 'length', '今日概况头条的大数字（专用）'),
    ],
  },
  {
    id: 'size',
    title: '控件的高度和版面',
    items: [
      t('ctl-h-xs', 'length', '控件高度：最小一档'),
      t('ctl-h-sm', 'length', '控件高度：小'),
      t('ctl-h-md', 'length', '控件高度：默认'),
      t('ctl-h-lg', 'length', '控件高度：大'),
      t('col-inset', 'length', '栏里：字和图形的边缘离栏边'),
      t('card-inset', 'length', '卡片里：字和图形的边缘离卡片边'),
      t('row-bleed', 'length', '看不见边的行：底往外多出的'),
      t('col-head-h', 'length', '栏头的高'),
      t('col-left-w', 'length', '全屏的左栏宽'),
      t('col-right-w', 'length', '全屏的右栏宽'),
      t('timeline-inset', 'length', '时间线两边留的'),
      t('chev-size', 'length', '小箭头：盒的大小'),
      t('chev-ink', 'length', '小箭头：图形离盒的左右'),
      t('chev-ink-v', 'length', '小箭头：朝上、朝下时图形离盒的左右'),
      t('win-head-h', 'length', '窗口标题栏的高'),
      t('sb', 'length', '滚动条的宽（滚动区预留的位置）'),
      t('veil', 'color', '左右栏的底（比窗口更暗的一层）'),
      t('kv-w', 'length', '名称和值：名称一列的宽'),
      t('set-ctl-w', 'length', '设置行：右边输入框的宽'),
      t('composer-h', 'length', '输入区的最小高'),
      t('row-h-2', 'length', '列表行的高：两行的（最小）'),
      t('row-h-1', 'length', '列表行的高：一行的'),
      t('focus-w', 'length', '键盘焦点的框：粗细'),
      t('focus-gap', 'length', '键盘焦点的框：离元素'),
    ],
  },
];
