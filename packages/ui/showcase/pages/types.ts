import type { ComponentType } from 'react';
import type { EntryId } from '../entry-ids';

/* 一个组件页的定义（手写，一个组件一份，放在 showcase/pages/ 下）。
   预览里的舞台、预设、自动演示、调节的格子、用法代码、代码标签、属性表、相关条目都从这一份里来。
   定义用 definePage 写：能调的项（controls）定下以后，舞台、光的颜色（spot）、演示的脚本、用法代码收到的「各项当前的值」
   都是带类型的（v.variant 是字符串、v.pressed 是布尔值），写错项的名字类型检查就报错。
   属性表、方法表用 propsTable、methodsTable 写：每一行的名字必须是组件属性类型、对象的键；相关条目的 id 必须是真有的条目。
   舞台里的组件能把值写回去（Stage 收到的 set，用户在舞台里直接拨开关、点分段，调节的格子和用法代码跟着变）；
   自动演示的指针能挪到舞台里指定的一处、真的点一下（step 的 to、click）；表可以没有、可以不止一张（tables，几张时每张写组件名）；
   舞台可以要高一点（stageHeight）；预设的圆点颜色由定义给（dots）；舞台里摆的东西自己是光面窗口时写 plain（暗底），要透出页面后面的东西时写 clear（透明）；没有脚本、又要在舞台角上写一句现在的状态时写 status。
   表单控件还要三样：多行的值（multiline 项，换行在值里）、脚本的一步里让舞台里某个元素显示成有焦点（focus，不真的聚焦）、
   一个字一个字打出来的简便写法（typing）。
   浮层类还要三样：靠悬停打开的（提示气泡、悬停打开的弹出框）指针到那里时派发鼠标进入、挪开时派发鼠标离开（Aim 的 hover）、
   会让页面上冒出东西的步（打开浮层、发 toast）按同一套规矩跳过（popup）、对象本身能调用时方法表多一行调用本身（toast(…)）。 */

/** 各项当前的值：项的 key → 值（下拉、分段、文字是字符串，开关是布尔值，滑块是数） */
export type Values = Readonly<Record<string, string | number | boolean>>;

type Pairs = readonly (readonly [value: string, label: string])[];
interface Named {
  /** 值里的名字，也是用法代码、脚本里用的名字 */
  key: string;
  /** 调节的格子上写的名称，也是控件念出来的名字 */
  label: string;
  /** 不出现在调节的格子里：不是让人调的属性，只是演示和舞台之间传的状态（比如浮层开没开）。
      照旧是各项的值之一：脚本能换、舞台能读能写回、用法能读，「恢复默认」「重播」把它放回初始值；
      但不画调节的格子，也不算进「改过没有」（只是点开了浮层，「恢复默认」不该亮） */
  hidden?: boolean;
}

type Choice = Named & { options: Pairs; init: string };

/** 能调的一项，六种控件：下拉选择、分段选择、开关、文字、多行文字、滑块 */
export type Control =
  | (Choice & { kind: 'select' })
  | (Choice & { kind: 'seg' })
  | (Named & { kind: 'switch'; init: boolean })
  | (Named & { kind: 'text'; init: string })
  /** 多行文字：值是带换行的字符串（多行输入的内容；列表编辑一行一项，也用它） */
  | (Named & { kind: 'multiline'; init: string })
  | (Named & {
      kind: 'slider';
      min: number;
      max: number;
      step?: number;
      /** 数值后面的单位 */
      unit?: string;
      init: number;
    });

type ValueOf<E extends Control> = E extends { kind: 'switch' }
  ? boolean
  : E extends { kind: 'slider' }
    ? number
    : string;
/** 从一组能调的项算出「各项的值」的类型 */
export type ValuesOf<C extends readonly Control[]> = {
  readonly [E in C[number] as E['key']]: ValueOf<E>;
};
/** 下拉、分段两种项的 key（预设只能取这两种） */
type OptionKeys<C extends readonly Control[]> = Extract<
  C[number],
  { kind: 'select' | 'seg' }
>['key'];

/** 预设圆点的颜色：一个颜色，或者带一圈细线的（填充色、线的颜色） */
export type PresetDot = string | { fill: string; ring: string };
/** 单行、多行文字项的 key（文字预设只能取这两种） */
type TextKeys<C extends readonly Control[]> = Extract<
  C[number],
  { kind: 'text' | 'multiline' }
>['key'];
/** 下拉、分段项的全部选项值（预设圆点的 key 只能取这些） */
type OptionValues<C extends readonly Control[]> = C[number] extends infer E
  ? E extends {
      kind: 'select' | 'seg';
      options: readonly (readonly [infer V extends string, string])[];
    }
    ? V
    : never
  : never;

/** 指针要去的地方：target 是舞台里被放大的那个组件，away 是挪开；
    对象是组件里的一处：sel 是舞台里的选择器（如分段选择的某一段，不写就是组件本身），at 是在那一处的框里取点的位置
    （横、纵各占多少，0 到 1，不写时在中间偏下一点）。sel 和 at 至少写一个。
    move：指针到那里时对那一处派发一次鼠标移动（pointermove），让靠鼠标移动才动的悬停高亮（库的列表悬停高亮 useGlide、浮层里的项）也动起来；
    只是派发事件，不聚焦。
    hover：靠悬停打开的（提示气泡、悬停打开的弹出框）用：指针到那里时先派发一次带位移的指针移动（pointermove），再对那一处派发鼠标进入（mouseenter）和一次带位移的鼠标移动（mousemove，
    提示气泡认的是「鼠标在按钮上停了一会儿」），指针挪到别处或挪开、演示停下时派发鼠标离开（mouseleave）；只派发事件，不聚焦，派发的事件是不可信的（isTrusted 为 false），不会当成用户的鼠标。
    几个按钮连着扫过去时，上一个的离开和下一个的进入在同一刻派发（提示气泡「刚关、马上移到下一个就立即出现」才看得到）。
    fast：这一下指针挪得快（过渡约 0.06 秒，平常 0.66 秒）：几步连着、几十毫秒一步地跟着一个在动的东西（拖动的把手）时用，不然指针总是落后 */
export type Aim =
  | 'target'
  | 'away'
  | {
      sel: string;
      at?: readonly [fx: number, fy: number];
      move?: boolean;
      hover?: boolean;
      fast?: boolean;
    }
  | {
      sel?: undefined;
      at: readonly [fx: number, fy: number];
      move?: boolean;
      hover?: boolean;
      fast?: boolean;
    };

/** 自动演示的一步：等一会儿，然后指针挪过去或挪开、按一下、真的点一下、改几项的值（都可选） */
export interface Step<V> {
  /** 毫秒 */
  wait: number;
  /** 指针挪到哪里并显示悬停；away 是挪开 */
  to?: Aim;
  /** 指针上放一圈扩开的光（只是样子，组件没有反应） */
  press?: boolean;
  /** 在指针指着的那一处真的点一下：派发一次点击事件（组件自己的状态会变，如两步确认变成待确认），不移键盘焦点；同时放一圈光 */
  click?: boolean;
  /** 这一步点下去以后，组件自己写回的值（开关拨了、分段选中了哪一段）。运行时不读（真的值是组件写回来的），
      只给两处检查用：脚本走完一整轮以后各项必须回到初始值，不然每一轮开头会有一次没人点的跳变（测试）；
      开发时每次点完核对真的值是不是「点之前的值加上 result」，对不上在控制台警告（useAutoDemo）。
      限制：组件里面的状态（两步确认的待确认、小箭头的展开）不经「各项的值」，result 表达不了、核对不到。
      用户一动演示就停，还没做的核对随之取消，不会拿用户改过的值来比 */
  result?: Partial<V>;
  set?: Partial<V>;
  /** 让舞台里的一个元素显示成「有键盘焦点」的样子（选择器相对舞台里放大的那一块）：给它加强制的类 sc-focus（见 lib/force-states.ts），
      不真的聚焦、不动用户的键盘焦点。显示到下一次写 focus 或这一轮停下；false 是去掉。每一步的值换完以后会再找一遍，元素被重新挂上也跟得上 */
  focus?: string | false;
  /** 这一步会让页面上冒出东西：打开一个浮层（Base UI 在浮层打开时把键盘焦点放进去，浏览器会把页面滚到那一项），或者点一下舞台里的钮发一条 toast。
      用户的焦点正在舞台外面的输入框（筛选框、调节格子里的输入）里或者开着的浮层（调节格子里的下拉选择等）里、
      指针指着的那个元素（这一步要去的地方，没有就是指针现在指着的地方；指着的是组件本身或挪开时，取舞台里带 aria-haspopup 的元素，再没有就取放大的那一块）不在视口里、或者标签页在后台时，这一步整个不做（值不换、不点，不打断用户打字、不把页面拽回来、不在看不见的地方冒东西），别的步接着走；
      做了的话，浮层收起以后（下一个写了 restore 的步）焦点回到打开之前的地方 */
  popup?: boolean;
  /** 浮层收起以后把键盘焦点还给打开之前的元素（之前没有焦点就还在页面上，不留在钮上）；和 popup 配对 */
  restore?: boolean;
}

export interface PropRow<Name extends string = string> {
  name: Name;
  type: string;
  /** 没有默认值的不写，显示成「—」 */
  def?: string;
}
export interface MethodRow extends PropRow {
  /** 显示用的写法，如 fx.burst(x, y, options?) */
  sig: string;
}
/** 属性表（组件）或方法表（星尘这样只有方法的）。表头的名字和「N 项」都从这里来；
    of 是这张表讲的组件名：一页只有一张表时不用写，几张时每张都要写（标题是「属性」后面跟这个名字） */
export type Table = (
  | {
      kind: 'props';
      rows: readonly PropRow[];
      /** 「其余属性」那一行：透传到哪种元素的属性（类型的写法） */
      rest?: string;
    }
  | { kind: 'methods'; rows: readonly MethodRow[] }
) & { of?: string };
/** 写了组件名的表 */
export type NamedTable = Table & { of: string };

/** 给一张表写上它讲的组件名 */
export function named(of: string, table: Table): NamedTable {
  return { ...table, of };
}

/** 一个字一个字打出来：key 这一项的值依次是 text 的前 1 个、前 2 个……个字，每个字隔 each 毫秒（默认 150）；
    换行也算一个字。返回的步骤展开进脚本里；key 必须是脚本所在页面里的一项（写错项的名字类型检查报错） */
export function typing<K extends string>(
  key: K,
  text: string,
  each = 150,
): Step<{ readonly [P in K]: string }>[] {
  const chars = Array.from(text);
  return chars.map((_, i) => ({
    wait: each,
    set: { [key]: chars.slice(0, i + 1).join('') } as { readonly [P in K]?: string },
  }));
}

/** 属性表。写成 propsTable<ButtonProps>([...])：名字不是 ButtonProps 的键时类型检查报错。类型、默认值两列是手写的，查不了，照库里的实际写 */
export function propsTable<P>(rows: readonly PropRow<keyof P & string>[], rest?: string): Table {
  return { kind: 'props', rows, rest };
}

/** 方法表里的一行：名字对着对象的键，显示用的写法必须以「前缀.名字(」开头 */
type MethodRowOf<O, Prefix extends string> = {
  [K in keyof O & string]: PropRow<K> & { sig: `${Prefix}.${K}(${string}` };
}[keyof O & string];
/** 对象本身能调用时（toast('…', options)），方法表里可以再多一行：名字就是前缀，写法以「前缀(」开头；对象不能调用时这一行不存在（类型是 never） */
type CallRowOf<O, Prefix extends string> = O extends (...args: never[]) => unknown
  ? PropRow<Prefix> & { sig: `${Prefix}(${string}` }
  : never;
/** 方法表。写成 methodsTable<typeof fx, 'fx'>([...])：名字不是 fx 的键、写法和名字对不上时类型检查报错；
    对象本身能调用的（toast）可以多写一行调用本身（名字是前缀） */
export function methodsTable<O, Prefix extends string>(
  rows: readonly (MethodRowOf<O, Prefix> | CallRowOf<O, Prefix>)[],
): Table {
  return { kind: 'methods', rows };
}

/** 引入样式的默认写法：只有 @luoli/ui/styles.css */
export const DEFAULT_STYLES: readonly string[] = ['@luoli/ui/styles.css'];

interface PageSpec<C extends readonly Control[]> {
  /** 舞台里的组件放大几倍（CSS 的 zoom）；带浮层的、自己很大的不放大，写 1 */
  zoom: number;
  controls: C;
  /** 舞台里的高度（像素），默认 400；有高的组件（空状态、展开的折叠）要高一点时写 */
  stageHeight?: number;
  /** 舞台里摆什么，收当前各项的值；用户在舞台里直接操作组件（拨开关、点分段）时调 set 把新的值写回去，
      调节的格子、用法代码跟着变，演示也就停了（自动演示自己点的那几下不会停它） */
  Stage: ComponentType<{ v: ValuesOf<C>; set: (patch: Partial<ValuesOf<C>>) => void }>;
  /** 舞台下沿的一排预设：取哪一个下拉、分段项的选项 */
  preset?: OptionKeys<C>;
  /** 舞台下沿的一排文字预设：点一个就把这一项（单行、多行文字项）的值换成那段文字；按钮上写 label，当前值正好是那段文字的亮着。和 preset 不同时写 */
  presetTexts?: {
    key: TextKeys<C>;
    items: readonly (readonly [label: string, text: string])[];
  };
  /** 预设按钮前面小圆点的颜色，按选项的值给；不写就没有小圆点 */
  dots?: Partial<Record<OptionValues<C>, PresetDot>>;
  /** 这一页的光的颜色和强弱，跟着当前的值算：写 rgba，颜色去掉透明度当光面的光的颜色，透明度折成亮度（0.3 算平常的亮）；
      不写的页按类别取色（lib/stage-lit.ts）。名字是舞台还有聚光的时候起的，现在这一项管光面的光 */
  spot?: (v: ValuesOf<C>) => string;
  /** 舞台里摆的东西自己是光面（窗口）：舞台只留一个暗的底、不放光，窗口的边界才看得出 */
  plain?: true;
  /** 舞台透明：不放光、不画底，透出页面后面的东西（背景星空那一页：舞台是一扇看得见后面星空的窗）；细线、预设、「重播」照旧。和 plain 不同时写 */
  clear?: true;
  /** 舞台右上角的标记（「重播」左边，样子同「演示中」）：写一句话，跟着当前各项的值和动画开关变；没有脚本的页（背景星空）用它写现在的状态。有脚本的页不写：那里是「演示中」「已暂停」 */
  status?: (v: ValuesOf<C>, motion: boolean) => string;
  /** 自动演示的脚本，循环播放；自己会动的、交给用户玩的组件不写 */
  script?: readonly Step<ValuesOf<C>>[];
  /** 引入的那几行；不写就是没有 */
  imports?: (v: ValuesOf<C>) => string;
  /** 用法的几行（不带引入） */
  usage: (v: ValuesOf<C>) => string;
  /** 要引的样式（模块名）；不写就是只有 @luoli/ui/styles.css */
  styles?: readonly string[];
  /** 属性表、方法表：一个组件一张；没有单个组件的页不写；几张时每张要写组件名（named） */
  tables?: readonly [] | readonly [Table] | readonly [NamedTable, NamedTable, ...NamedTable[]];
  /** 相关的条目 */
  related?: readonly EntryId[];
  /** 组件名下面的一句话：仅在名称不足以说明用途时写，不超过一行 */
  blurb?: string;
}

/** 条目清单里挂的页面定义（去掉了「各项的值」的具体类型：清单里各个页面的值各不相同） */
export interface PageDef {
  zoom: number;
  controls: readonly Control[];
  stageHeight?: number;
  Stage: ComponentType<{ v: Values; set: (patch: Partial<Values>) => void }>;
  preset?: string;
  presetTexts?: { key: string; items: readonly (readonly [label: string, text: string])[] };
  dots?: Readonly<Record<string, PresetDot>>;
  spot?: (v: Values) => string;
  plain?: true;
  clear?: true;
  status?: (v: Values, motion: boolean) => string;
  script?: readonly Step<Values>[];
  imports: (v: Values) => string;
  usage: (v: Values) => string;
  styles: readonly string[];
  tables: readonly Table[];
  related: readonly EntryId[];
  blurb?: string;
}

/** 写一个页面的定义 */
export function definePage<const C extends readonly Control[]>(spec: PageSpec<C>): PageDef {
  /* 运行时的值总是从 controls 的初始值和调节来的，和 ValuesOf<C> 一致；
     函数的参数类型在这里抹掉（函数参数逆变，ValuesOf<C> 的函数不能直接放进收 Values 的位置） */
  return {
    ...spec,
    imports: spec.imports ?? (() => ''),
    styles: spec.styles ?? DEFAULT_STYLES,
    tables: spec.tables ?? [],
    related: spec.related ?? [],
  } as unknown as PageDef;
}
