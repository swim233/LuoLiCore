import type { ComponentType } from 'react';
import type { EntryId } from '../entry-ids';

/* 一个组件页的定义（手写，一个组件一份，放在 showcase/pages/ 下）。
   预览里的舞台、预设、自动演示、调节的格子、用法代码、代码标签、属性表、相关条目都从这一份里来。
   定义用 definePage 写：能调的项（controls）定下以后，舞台、聚光的颜色、演示的脚本、用法代码收到的「各项当前的值」
   都是带类型的（v.variant 是字符串、v.pressed 是布尔值），写错项的名字类型检查就报错。
   属性表、方法表用 propsTable、methodsTable 写：每一行的名字必须是组件属性类型、对象的键；相关条目的 id 必须是真有的条目。
   舞台里的组件能把值写回去（Stage 收到的 set，用户在舞台里直接拨开关、点分段，调节的格子和用法代码跟着变）；
   自动演示的指针能挪到舞台里指定的一处、真的点一下（step 的 to、click）；表可以没有、可以不止一张（tables，几张时每张写组件名）；
   舞台可以要高一点（stageHeight）；预设的圆点颜色由定义给（dots）。 */

/** 各项当前的值：项的 key → 值（下拉、分段、文字是字符串，开关是布尔值，滑块是数） */
export type Values = Readonly<Record<string, string | number | boolean>>;

type Pairs = readonly (readonly [value: string, label: string])[];
interface Named {
  /** 值里的名字，也是用法代码、脚本里用的名字 */
  key: string;
  /** 调节的格子上写的名称，也是控件念出来的名字 */
  label: string;
}

type Choice = Named & { options: Pairs; init: string };

/** 能调的一项，五种控件：下拉选择、分段选择、开关、文字、滑块 */
export type Control =
  | (Choice & { kind: 'select' })
  | (Choice & { kind: 'seg' })
  | (Named & { kind: 'switch'; init: boolean })
  | (Named & { kind: 'text'; init: string })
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
    （横、纵各占多少，0 到 1，不写时在中间偏下一点）。sel 和 at 至少写一个 */
export type Aim =
  | 'target'
  | 'away'
  | { sel: string; at?: readonly [fx: number, fy: number] }
  | { sel?: undefined; at: readonly [fx: number, fy: number] };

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

/** 属性表。写成 propsTable<ButtonProps>([...])：名字不是 ButtonProps 的键时类型检查报错。类型、默认值两列是手写的，查不了，照库里的实际写 */
export function propsTable<P>(rows: readonly PropRow<keyof P & string>[], rest?: string): Table {
  return { kind: 'props', rows, rest };
}

/** 方法表里的一行：名字对着对象的键，显示用的写法必须以「前缀.名字(」开头 */
type MethodRowOf<O, Prefix extends string> = {
  [K in keyof O & string]: PropRow<K> & { sig: `${Prefix}.${K}(${string}` };
}[keyof O & string];
/** 方法表。写成 methodsTable<typeof fx, 'fx'>([...])：名字不是 fx 的键、写法和名字对不上时类型检查报错 */
export function methodsTable<O, Prefix extends string>(
  rows: readonly MethodRowOf<O, Prefix>[],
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
  /** 预设按钮前面小圆点的颜色，按选项的值给；不写就没有小圆点 */
  dots?: Partial<Record<OptionValues<C>, PresetDot>>;
  /** 舞台中间那团聚光的颜色，跟着当前的值算 */
  spot?: (v: ValuesOf<C>) => string;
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
  dots?: Readonly<Record<string, PresetDot>>;
  spot?: (v: Values) => string;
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
