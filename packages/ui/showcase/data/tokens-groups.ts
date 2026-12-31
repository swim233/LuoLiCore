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
const f = (name: string, note?: string): TokenItem => ({
  name: `--ll-${name}`,
  kind: 'fill',
  note,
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
    id: 'ground',
    title: '底',
    items: [
      c('bg', '页面最底下的颜色，也是要一个单色时用的'),
      f('bg-page', '页面'),
      c('bg-top', '页面顶上那一段的单色：盖在滚动内容上的渐变从它开始'),
      f('sheet', '对话、整页'),
      c('sheet-top', '对话、整页：上头的单色'),
      c('sheet-bot', '对话、整页：下头的单色'),
      c('l1', '卡片'),
      c('l1-hover', '卡片悬停'),
      c('dialog', '对话框'),
      c('pop', '浮层：菜单、弹出框、提示条'),
      c('tip', '提示气泡'),
      c('code', '代码块'),
    ],
  },
  {
    id: 'ctl',
    title: '控件的底',
    items: [
      c('l2', '控件、选中的行、分组的盒子、别人的气泡'),
      c('l3', '控件悬停、按下'),
      c('chip', '放在 l2 上面的小钮、小块'),
      c('chip-hover', '放在 l2 上面的小钮、小块：悬停'),
      c('well', '凹下去的：输入框、选择框、数字框、关着的开关'),
      c('well-hover', '凹下去的：悬停'),
      c('hover', '没有底的行、钮：悬停'),
      c('press', '没有底的行、钮：按下'),
      t('disabled-opacity', 'number', '禁用时的不透明度'),
    ],
  },
  {
    id: 'line',
    title: '细边和线',
    items: [
      c('edge-hi', '细边的上缘'),
      c('edge-lo', '细边的下缘'),
      t('edge-fall', 'length', '细边从上缘的亮落到下缘的暗，落这么高'),
      s('edge', '画在 box-shadow 里的细边', '--ll-l1'),
      s('edge-pop', '浮层的细边', '--ll-pop'),
      c('line', '分隔线'),
      c('line-hi', '亮一档'),
    ],
  },
  {
    id: 'text',
    title: '字',
    items: [
      c('fg', '主要文字'),
      c('fg-2', '次要文字'),
      c('fg-3', '三级文字、没选中的标签'),
      c('fg-dim', '最淡：时间、说明'),
      c('fg-off', '不能用的控件'),
    ],
  },
  {
    id: 'accent',
    title: '靛蓝',
    items: [
      c('accent', '只当底：主按钮、开关、未读数、图表'),
      c('accent-hover', '主按钮悬停'),
      c('accent-deep', '自己的气泡'),
      c('accent-text', '当字：链接、正在进行、新消息的时间'),
      c('accent-soft', '淡底'),
      c('on-accent', '压在靛蓝上的字'),
      c('moon', '左上角的月亮'),
    ],
  },
  {
    id: 'status',
    title: '提醒、出错、成功',
    items: [
      c('warn', '提醒：未保存、重试中'),
      c('danger', '出错'),
      c('danger-pale', '出错的浅色字'),
      c('danger-solid', '危险操作的确认钮的底，上面是白字'),
      c('danger-solid-hover', '危险操作的确认钮悬停'),
      c('danger-soft', '出错的淡底'),
      c('ok', '成功'),
    ],
  },
  {
    id: 'misc',
    title: '黑白、遮罩和滚动条',
    items: [
      c('white'),
      c('black'),
      c('mask', '只用于遮罩的不透明部分'),
      c('dim', '对话框后面的遮罩'),
      c('viewer-bg', '看图层后面'),
      c('scrollbar', '滚动条的颜色'),
    ],
  },
  {
    id: 'chart',
    title: '图表',
    items: [
      c('c0', '命中缓存'),
      c('c1', '未命中'),
      c('c2', '输出'),
      c('bar', '排行的条'),
      c('bar-hover', '排行的条：悬停'),
    ],
  },
  {
    id: 'kind',
    title: '会话的种类',
    items: [
      c('kind-group', '群聊'),
      c('kind-private', '私聊'),
      c('kind-web', '网页'),
      c('kind-cli', 'CLI'),
    ],
  },
  {
    id: 'who',
    title: '头像的底',
    items: [c('avatar-fg', '头像上的字'), ...Array.from({ length: 10 }, (_, i) => c(`who-${i}`))],
  },
  {
    id: 'bubble',
    title: '气泡',
    items: [
      c('bubble-self-bg', '自己的底'),
      c('bubble-self-fg', '自己的字'),
      c('bubble-self-fg-2', '自己的气泡里次要的字'),
      c('bubble-self-fg-3', '自己的气泡里说明的字、最淡的字'),
      c('bubble-self-link', '自己的气泡里的链接、@'),
      s('bubble-self-edge', '自己的气泡的边', '--ll-bubble-self-bg'),
      c('bubble-other-bg', '别人的底'),
      c('bubble-other-fg', '别人的字'),
      c('bubble-code-inline', '行内代码的底'),
      c('bubble-code-block', '代码块的底'),
    ],
  },
  {
    id: 'media',
    title: '图片、视频上的小钮',
    items: [c('media-btn-bg', '小钮和时长标签的底'), c('media-btn-bg-hover', '悬停')],
  },
  {
    id: 'font',
    title: '字体',
    items: [
      t('font-ui', 'font', '界面'),
      t('font-mono', 'font', '等宽：日志、代码、路径；中文用 JetBrains Maple Mono（装了才有）'),
      t('font-mono-ui', 'font', '等宽的英文数字加界面字的中文：要打中文、读中文的输入框、编辑框'),
    ],
  },
  {
    id: 'motion',
    title: '动画',
    items: [
      t('ease-out', 'curve', '悬停、淡入淡出'),
      t('ease-soft', 'curve', '位移'),
      ...[6, 8, 10, 12, 22, 34].map((n) =>
        t(`ease-soft-${n}`, 'curve', `位移：带字的、挪固定 ${n} 像素的`),
      ),
      ...[8, 10].map((n) => t(`ease-exit-${n}`, 'curve', `浮层收起：带字的、挪固定 ${n} 像素的`)),
      t('ease-pop', 'curve', '弹出来的小东西'),
      t('dur-soft', 'time', '位移'),
      t('dur-pop', 'time', '弹出来的小东西'),
      t('dur-hover', 'time', '悬停：按钮的底色'),
      t('dur-tip', 'time', '停上去才出的小东西：淡入淡出'),
      t('dur-dim', 'time', '对话框的遮罩：淡入淡出'),
      t('dur-exit', 'time', '浮层收起'),
    ],
  },
  {
    id: 'z',
    title: '层级',
    items: [
      t('z-popover', 'z', '弹出框、下拉菜单'),
      t('z-dialog', 'z', '对话框'),
      t('z-toast', 'z', '提示条'),
      t('z-tooltip', 'z', '提示气泡'),
    ],
  },
  {
    id: 'scale',
    title: '刻度和专用值',
    items: [
      ...[11, 12, 13, 14, 15, 16, 18].map((n) => t(`text-${n}`, 'length')),
      ...[2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 24, 28].map((n) => t(`space-${n}`, 'length')),
      ...[3, 5, 8, 14, 16, 18, 20, 22, 24, 26, 'full'].map((n) => t(`radius-${n}`, 'length')),
      t('bubble-text', 'length', '气泡的字号（专用）'),
      t('bubble-leading', 'length', '气泡的行高（专用）'),
      t('bubble-radius', 'length', '气泡的圆角（专用）'),
      t('text-figure', 'length', '统计的大数字（专用）'),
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
      t('page-inset', 'length', '整页的内容离边'),
      t('card-inset', 'length', '卡片的内容离边'),
      t('row-bleed', 'length', '看不见边的行：底往外多出的'),
      t('page-head-h', 'length', '整页的头高'),
      t('col-head-h', 'length', '栏头的高'),
      t('col-left-w', 'length', '左栏的宽'),
      t('col-right-w', 'length', '右栏的宽'),
      t('sb', 'length', '滚动条的宽（滚动区预留的位置）'),
      t('kv-w', 'length', '名称和值：名称一列的宽'),
      t('set-ctl-w', 'length', '设置行：右边输入框的宽'),
      t('chev-size', 'length', '小箭头：盒的大小'),
      t('chev-ink', 'length', '小箭头：图形离盒的左右'),
      t('chev-ink-v', 'length', '小箭头：朝上、朝下时图形离盒的左右'),
      c('focus-c', '键盘焦点的框：颜色'),
      t('focus-w', 'length', '键盘焦点的框：粗细'),
      t('focus-gap', 'length', '键盘焦点的框：离元素'),
      t('toast-left', 'length', '提示条对着的那一块离视口左边'),
      t('toast-right', 'length', '提示条对着的那一块离视口右边'),
      t('toast-bottom', 'length', '提示条离视口底边'),
    ],
  },
];
