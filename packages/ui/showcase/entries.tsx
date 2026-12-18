import type { ComponentType } from 'react';
import type { EntryId } from './entry-ids';
import { avatarPage } from './pages/avatar';
import { composerPage } from './pages/composer';
import { kvPage } from './pages/kv';
import { setRowPage } from './pages/setrow';
import { termPage } from './pages/term';
import { windowPage } from './pages/window';
import { badgePage } from './pages/badge';
import { buttonPage } from './pages/button';
import { chevronPage } from './pages/chevron';
import { confirmPage } from './pages/confirm';
import { dialogPage } from './pages/dialog';
import { imageViewerPage } from './pages/image-viewer';
import { dotPage } from './pages/dot';
import { dropdownPage } from './pages/dropdown';
import { dustPage } from './pages/dust';
import { iconButtonPage } from './pages/icon-button';
import { emptyPage } from './pages/empty';
import { fieldPage } from './pages/field';
import { foldPage } from './pages/fold';
import { iconsPage } from './pages/icons';
import { inWindowPage } from './pages/in-window';
import { inputPage } from './pages/input';
import { menuPage } from './pages/menu';
import { numberPage } from './pages/number';
import { passwordPage } from './pages/password';
import { popoverPage } from './pages/popover';
import { profileCardPage } from './pages/profile-card';
import { selectPage } from './pages/select';
import { textareaPage } from './pages/textarea';
import { toastPage } from './pages/toast';
import { tooltipPage } from './pages/tooltip';
import { checkboxPage } from './pages/checkbox';
import { formFieldPage } from './pages/form-field';
import { formSamplePage } from './pages/form-sample';
import { listEditPage } from './pages/list-edit';
import { radioPage } from './pages/radio';
import { sliderPage } from './pages/slider';
import { linkPage } from './pages/link';
import { meterPage } from './pages/meter';
import { noticePage } from './pages/notice';
import { bubblePage } from './pages/bubble';
import { bubblePartsPage } from './pages/bubble-parts';
import { glidePage } from './pages/glide';
import { markdownPage } from './pages/markdown';
import { typingPage } from './pages/typing';
import { vlogPage } from './pages/vlog';
import { wheelPage } from './pages/wheel';
import { panePage } from './pages/pane';
import { rollPage } from './pages/roll';
import { rowPage } from './pages/row';
import { segPage } from './pages/seg';
import { skeletonPage } from './pages/skeleton';
import { skyPage } from './pages/sky';
import { smallPage } from './pages/small';
import { spinnerPage } from './pages/spinner';
import { statPage } from './pages/stat';
import { switchPage } from './pages/switch';
import { tabsPage } from './pages/tabs';
import { tagPage } from './pages/tag';
import { timePage } from './pages/time';
import { titlePage } from './pages/title';
import { typedPage } from './pages/typed';
import type { PageDef } from './pages/types';
import { Scale } from './sections/Scale';
import { Surfaces } from './sections/Surfaces';
import { Tokens } from './sections/Tokens';
import { MarkdownBlock } from './sections/chat/MarkdownBlock';
import { PartsStates } from './sections/chat/PartsStates';
import { RoleBlock } from './sections/chat/RoleBlock';
import { StreamBlock } from './sections/chat/StreamBlock';
import { TypingBlock } from './sections/chat/TypingBlock';
import { ButtonBlock, IconButtonBlock } from './sections/controls/ButtonBlocks';
import { FoldBlock } from './sections/controls/FoldBlocks';
import { FieldBlock, LinkBlock } from './sections/controls/FormBlocks';
import { IconsBlock } from './sections/controls/IconsBlock';
import {
  AvatarBlock,
  BadgeBlock,
  ChevronBlock,
  DotBlock,
  SpinnerBlock,
  TagBlock,
} from './sections/controls/MarkBlocks';
import { EmptyBlock, NoticeBlock, SkeletonBlock } from './sections/controls/NoticeBlocks';
import { RowBlock } from './sections/controls/RowBlocks';
import { SmallBlock } from './sections/controls/SmallBlocks';
import { MeterBlock, RollBlock, StatBlock } from './sections/controls/StatBlocks';
import { TabsBlock } from './sections/controls/TabBlocks';
import { TimeBlock, TitleBlock } from './sections/controls/TitleBlocks';
import { ConfirmBlock, SegBlock, SwitchBlock } from './sections/controls/ToggleBlocks';
import { TermBlock } from './sections/chat/TermBlock';
import { CheckBlock, RadioBlock, SliderBlock } from './sections/forms/ChoiceBlocks';
import { ComposerBlock } from './sections/forms/ComposerBlock';
import { KvBlock, SetRowBlock, WindowBlock as WinBlock } from './sections/layout/LayoutBlocks';
import { FieldBlock as FormFieldBlock } from './sections/forms/FieldBlock';
import {
  InputBlock,
  NumberBlock,
  PasswordBlock,
  TextareaBlock,
} from './sections/forms/InputBlocks';
import { ListEditBlock } from './sections/forms/ListEditBlock';
import { SampleBlock } from './sections/forms/SampleBlock';
import { SelectBlock } from './sections/forms/SelectBlock';
import { DustBlock } from './sections/fx/DustBlock';
import { SkyBlock } from './sections/fx/SkyBlock';
import { DialogBlock } from './sections/overlay/DialogBlock';
import { ImageViewerBlock } from './sections/overlay/ImageViewerBlock';
import { DropdownBlock } from './sections/overlay/DropdownBlock';
import { MenuBlock } from './sections/overlay/MenuBlock';
import { PopoverBlock } from './sections/overlay/PopoverBlock';
import { ProfileCardBlock } from './sections/overlay/ProfileCardBlock';
import { ToastBlock } from './sections/overlay/ToastBlock';
import { TooltipBlock } from './sections/overlay/TooltipBlock';
import { WindowBlock } from './sections/overlay/WindowBlock';
import { GlideBlock } from './sections/scroll/GlideBlock';
import { LogBlock } from './sections/scroll/LogBlock';
import { PaneBlock } from './sections/scroll/PaneBlock';
import { WheelBlock } from './sections/scroll/WheelBlock';

/* 展示页的全部条目：一个条目一页、一个地址（#button）。左边的列表、顶栏的导航、地址的识别都从这里来。
   条目分两种，类型上分开写（组件条目不写页面定义，类型检查报错）：
   - 整页的（变量、刻度、面，放在「基础」类里）：Whole 是整页的内容；
   - 组件（其余 60 个）：page 是页面的定义（舞台、调节、用法、属性表……，写在 pages/ 下），States 是这个组件原来那一块状态演示（所有样子 × 尺寸 × 状态），放在「全部状态」标签里。
   id 的类型是 EntryId（entry-ids.ts 里的清单），写错了类型检查报错。 */
interface EntryBase {
  /** 地址里 # 后面的那段，也是 data-entry 的值 */
  id: EntryId;
  /** 页面上的名称，也是列表里的字 */
  title: string;
  /** 组件在代码里的名字（页首、列表的筛选用）；没有一个对应的名字的不写 */
  name?: string;
}
/** 整页的条目 */
export interface WholeEntry extends EntryBase {
  /** 整页的内容 */
  Whole: ComponentType;
  States?: never;
  page?: never;
}
/** 组件条目 */
export interface ComponentEntry extends EntryBase {
  Whole?: never;
  /** 原来那一块状态演示，「全部状态」标签里的内容 */
  States: ComponentType;
  /** 页面的定义（预览、代码、属性表） */
  page: PageDef;
}
export type Entry = WholeEntry | ComponentEntry;

export interface Category {
  /** 类别的 id；组件页的 main 上 data-section 写的就是它 */
  id: string;
  title: string;
  /** 这一类的入口，如 @luoli/ui/controls（页首写在类别名后面） */
  from?: string;
  entries: readonly Entry[];
}

export const CATEGORIES: readonly Category[] = [
  {
    id: 'base',
    title: '基础',
    entries: [
      { id: 'tokens', title: '变量', Whole: Tokens },
      { id: 'scale', title: '刻度', Whole: Scale },
      { id: 'surfaces', title: '面', Whole: Surfaces },
    ],
  },
  {
    id: 'controls',
    title: '基础控件',
    from: '@luoli/ui/controls',
    entries: [
      { id: 'button', title: '按钮', name: 'Button', States: ButtonBlock, page: buttonPage },
      {
        id: 'icon-button',
        title: '图标按钮',
        name: 'IconButton',
        States: IconButtonBlock,
        page: iconButtonPage,
      },
      { id: 'switch', title: '开关', name: 'Switch', States: SwitchBlock, page: switchPage },
      { id: 'seg', title: '分段选择', name: 'Seg', States: SegBlock, page: segPage },
      {
        id: 'confirm',
        title: '两步确认',
        name: 'ConfirmButton',
        States: ConfirmBlock,
        page: confirmPage,
      },
      { id: 'tag', title: '标签', name: 'Tag', States: TagBlock, page: tagPage },
      { id: 'avatar', title: '头像', name: 'Avatar', States: AvatarBlock, page: avatarPage },
      { id: 'badge', title: '数字徽标', name: 'Badge', States: BadgeBlock, page: badgePage },
      { id: 'dot', title: '状态点', name: 'Dot', States: DotBlock, page: dotPage },
      { id: 'spinner', title: '转圈', name: 'Spinner', States: SpinnerBlock, page: spinnerPage },
      {
        id: 'chevron',
        title: '小箭头',
        name: 'Chevron',
        States: ChevronBlock,
        page: chevronPage,
      },
      { id: 'icons', title: '图标', States: IconsBlock, page: iconsPage },
      { id: 'notice', title: '提示条', name: 'Notice', States: NoticeBlock, page: noticePage },
      { id: 'empty', title: '空状态', name: 'Empty', States: EmptyBlock, page: emptyPage },
      {
        id: 'skeleton',
        title: '骨架条',
        name: 'Skeleton',
        States: SkeletonBlock,
        page: skeletonPage,
      },
      { id: 'field', title: '表单项', name: 'Field', States: FieldBlock, page: fieldPage },
      { id: 'link', title: '链接', name: 'Link', States: LinkBlock, page: linkPage },
      { id: 'title', title: '标题', name: 'Title', States: TitleBlock, page: titlePage },
      { id: 'time', title: '时间', name: 'Time', States: TimeBlock, page: timePage },
      { id: 'stat', title: '统计格', name: 'Stat', States: StatBlock, page: statPage },
      { id: 'roll', title: '数字滚动', name: 'Roll', States: RollBlock, page: rollPage },
      { id: 'meter', title: '能量槽', name: 'Meter', States: MeterBlock, page: meterPage },
      { id: 'fold', title: '折叠', name: 'Fold', States: FoldBlock, page: foldPage },
      { id: 'tabs', title: '标签页', name: 'Tabs', States: TabsBlock, page: tabsPage },
      { id: 'row', title: '列表行', name: 'Row', States: RowBlock, page: rowPage },
      { id: 'small', title: '小件', States: SmallBlock, page: smallPage },
    ],
  },
  {
    id: 'forms',
    title: '表单',
    from: '@luoli/ui/forms',
    entries: [
      { id: 'input', title: '单行输入', name: 'Input', States: InputBlock, page: inputPage },
      {
        id: 'password',
        title: '密码',
        name: 'PasswordInput',
        States: PasswordBlock,
        page: passwordPage,
      },
      {
        id: 'number',
        title: '数字输入',
        name: 'NumberInput',
        States: NumberBlock,
        page: numberPage,
      },
      {
        id: 'textarea',
        title: '多行输入',
        name: 'Textarea',
        States: TextareaBlock,
        page: textareaPage,
      },
      { id: 'select', title: '下拉选择', name: 'Select', States: SelectBlock, page: selectPage },
      { id: 'checkbox', title: '复选框', name: 'Checkbox', States: CheckBlock, page: checkboxPage },
      { id: 'radio', title: '单选', name: 'Radio', States: RadioBlock, page: radioPage },
      { id: 'slider', title: '滑块', name: 'Slider', States: SliderBlock, page: sliderPage },
      {
        id: 'form-field',
        title: '表单项与校验',
        name: 'FormField',
        States: FormFieldBlock,
        page: formFieldPage,
      },
      {
        id: 'list-edit',
        title: '列表编辑',
        name: 'ListEdit',
        States: ListEditBlock,
        page: listEditPage,
      },
      { id: 'form-sample', title: '表单样例', States: SampleBlock, page: formSamplePage },
      {
        id: 'composer',
        title: '输入区',
        name: 'Composer',
        States: ComposerBlock,
        page: composerPage,
      },
    ],
  },
  {
    id: 'layout',
    title: '版面',
    from: '@luoli/ui/layout',
    entries: [
      { id: 'window', title: '窗口骨架', name: 'Window', States: WinBlock, page: windowPage },
      { id: 'kv', title: '名称和值', name: 'Kv', States: KvBlock, page: kvPage },
      { id: 'setrow', title: '设置行', name: 'SetRow', States: SetRowBlock, page: setRowPage },
    ],
  },
  {
    id: 'overlay',
    title: '浮层',
    from: '@luoli/ui/overlay',
    entries: [
      {
        id: 'dropdown',
        title: '下拉钮',
        name: 'MenuButton',
        States: DropdownBlock,
        page: dropdownPage,
      },
      { id: 'menu', title: '下拉菜单', name: 'Menu', States: MenuBlock, page: menuPage },
      {
        id: 'popover',
        title: '弹出框',
        name: 'Popover',
        States: PopoverBlock,
        page: popoverPage,
      },
      { id: 'in-window', title: '在窗口里', States: WindowBlock, page: inWindowPage },
      {
        id: 'tooltip',
        title: '提示气泡',
        name: 'Tooltip',
        States: TooltipBlock,
        page: tooltipPage,
      },
      {
        id: 'dialog',
        title: '对话框和确认框',
        name: 'Dialog',
        States: DialogBlock,
        page: dialogPage,
      },
      {
        id: 'image-viewer',
        title: '看图层',
        name: 'ImageViewer',
        States: ImageViewerBlock,
        page: imageViewerPage,
      },
      {
        id: 'profile-card',
        title: '资料卡',
        name: 'ProfileCard',
        States: ProfileCardBlock,
        page: profileCardPage,
      },
      { id: 'toast', title: 'toast', name: 'toast()', States: ToastBlock, page: toastPage },
    ],
  },
  {
    id: 'scroll',
    title: '滚动',
    from: '@luoli/ui/scroll',
    entries: [
      { id: 'pane', title: '窗格', name: 'Pane', States: PaneBlock, page: panePage },
      { id: 'vlog', title: '长列表', name: 'VirtualLog', States: LogBlock, page: vlogPage },
      { id: 'glide', title: '悬停高亮', name: 'useGlide', States: GlideBlock, page: glidePage },
      { id: 'wheel', title: '滚轮缓动', name: 'installWheel', States: WheelBlock, page: wheelPage },
    ],
  },
  {
    id: 'chat',
    title: '聊天内容',
    from: '@luoli/ui/chat',
    entries: [
      { id: 'bubble', title: '气泡', name: 'ChatBubble', States: RoleBlock, page: bubblePage },
      { id: 'bubble-parts', title: '气泡里的块', States: PartsStates, page: bubblePartsPage },
      {
        id: 'markdown',
        title: 'Markdown 和高亮',
        name: 'Markdown',
        States: MarkdownBlock,
        page: markdownPage,
      },
      {
        id: 'typing',
        title: '打字的三个点',
        name: 'ChatTyping',
        States: TypingBlock,
        page: typingPage,
      },
      { id: 'typed', title: '逐字输出', name: 'Typed', States: StreamBlock, page: typedPage },
      { id: 'term', title: '终端', name: 'Term', States: TermBlock, page: termPage },
    ],
  },
  {
    id: 'fx',
    title: '特效',
    from: '@luoli/ui/fx',
    entries: [
      { id: 'sky', title: '背景星空', name: 'sky', States: SkyBlock, page: skyPage },
      { id: 'dust', title: '星尘', name: 'fx', States: DustBlock, page: dustPage },
    ],
  },
];

export const ENTRIES: readonly Entry[] = CATEGORIES.flatMap((c) => c.entries);
export const ENTRY_IDS: readonly string[] = ENTRIES.map((e) => e.id);
/** 顶栏的「组件」指向的那一页 */
export const DEFAULT_ENTRY = 'button';
/** 首页的地址（#home）：不带地址、不认识的地址都到这里。首页不是条目，不在上面的清单里 */
export const HOME = 'home';

export const categoryOf = (entry: Entry): Category =>
  CATEGORIES.find((c) => c.entries.includes(entry))!;
/** main 上 data-section 的值：整页的条目是它自己的 id，组件是所在类别的 id */
export const sectionOf = (entry: Entry): string => (entry.Whole ? entry.id : categoryOf(entry).id);
