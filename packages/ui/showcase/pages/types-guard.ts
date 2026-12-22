import type { ButtonProps } from '../../src/controls';
import type { fx } from '../../src/fx';
import type { toast } from '../../src/overlay';
import type { ComponentEntry, Entry } from '../entries';
import { definePage, methodsTable, named, propsTable, typing } from './types';

/* 页面定义的类型守卫，只给类型检查用（pnpm typecheck）：没有文件引用它，不会运行。
   下面每一行 @ts-expect-error 都是一处故意写错的地方，类型检查必须在那里报错；没有这个标记的是写对的写法，守卫不能把它们拦掉。
   守卫失效（比如属性表的名字不再受检）时，那一行没有错可报，类型检查会反过来说「没用到的 @ts-expect-error」。
   运行时的行为在 types.test.ts */

const base = {
  zoom: 1,
  Stage: () => null,
  usage: () => '',
} as const;
const table = propsTable<ButtonProps>([]);
const controls = [
  { key: 'text', label: '文字', kind: 'text', init: '' },
  { key: 'on', label: '开', kind: 'switch', init: false },
  { key: 'size', label: '尺寸', kind: 'seg', options: [['a', 'a']], init: 'a' },
] as const;

/* 属性表、方法表的名字对着类型 */
{
  /* 写对的名字照常通过 */
  {
    propsTable<ButtonProps>([{ name: 'variant', type: 'string' }], 'Rest');
    methodsTable<typeof fx, 'fx'>([{ name: 'burst', sig: 'fx.burst(x, y)', type: 'T' }]);
  }

  /* 属性名写错：ButtonProps 里没有 varient */
  {
    // @ts-expect-error 属性名写错
    propsTable<ButtonProps>([{ name: 'varient', type: 'string' }]);
  }

  /* 对象本身能调用时（toast），方法表多一行调用本身：名字是前缀，写法以「前缀(」开头 */
  {
    methodsTable<typeof toast, 'toast'>([
      { name: 'toast', sig: 'toast(message, options?)', type: 'string' },
      { name: 'dismiss', sig: 'toast.dismiss(id?)', type: 'void' },
    ]);
    // @ts-expect-error 调用本身的写法必须以 toast( 开头
    methodsTable<typeof toast, 'toast'>([{ name: 'toast', sig: 'show(message)', type: '' }]);
    // @ts-expect-error toast 里没有 hide 这个方法
    methodsTable<typeof toast, 'toast'>([{ name: 'hide', sig: 'toast.hide(id)', type: '' }]);
    // @ts-expect-error fx 不能被调用，没有「调用本身」这一行
    methodsTable<typeof fx, 'fx'>([{ name: 'fx', sig: 'fx(x)', type: '' }]);
  }

  /* 方法名写错：fx 里没有 brust */
  {
    // @ts-expect-error 方法名写错
    methodsTable<typeof fx, 'fx'>([{ name: 'brust', sig: 'fx.brust(x, y)', type: '' }]);
  }

  /* 显示用的写法和方法名对不上 */
  {
    // @ts-expect-error burst 的写法不能是 fx.scatter(
    methodsTable<typeof fx, 'fx'>([{ name: 'burst', sig: 'fx.scatter(rect)', type: '' }]);
  }
}

/* 相关条目、各项的名字、各项的值 */
{
  /* 相关条目写了不存在的 id */
  {
    // @ts-expect-error 没有叫 no-such-entry 的条目
    definePage({ ...base, controls: [], related: ['no-such-entry'] });
  }

  /* plain 只能写 true（舞台里摆的是光面窗口时才写） */
  {
    definePage({ ...base, controls, plain: true });
    // @ts-expect-error plain 不能写 false，不需要时不写
    definePage({ ...base, controls, plain: false });
    // @ts-expect-error plain 不能写别的值
    definePage({ ...base, controls, plain: 'yes' });
  }

  /* clear 只能写 true（舞台要透出页面后面的东西时才写） */
  {
    definePage({ ...base, controls, clear: true });
    // @ts-expect-error clear 不能写 false，不需要时不写
    definePage({ ...base, controls, clear: false });
    // @ts-expect-error clear 不能写别的值
    definePage({ ...base, controls, clear: 'yes' });
  }

  /* status（舞台角上的标记）：收各项的值和动画开关，返回字；读了没有的项、返回的不是字都报错 */
  {
    definePage({
      ...base,
      controls,
      status: (v, motion) => (motion && v.on ? v.text : '静态'),
    });
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, status: (v) => String(v.colour) });
    // @ts-expect-error 返回的是字，不是数
    definePage({ ...base, controls, status: () => 3 });
  }

  /* 光的颜色（glow）、用法里读了没有的项 */
  {
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, glow: (v) => String(v.colour) });
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, usage: (v) => String(v.colour) });
  }

  /* 各项的值带着类型：文字是字符串，不能当数用 */
  {
    // @ts-expect-error 文字项的值是字符串，没有 toFixed
    definePage({ ...base, controls, glow: (v) => v.text.toFixed(2) });
  }

  /* 脚本改了没有的项、改成了类型不对的值 */
  {
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, script: [{ wait: 1, set: { colour: 'x' } }] });
    // @ts-expect-error 开关项的值是布尔值
    definePage({ ...base, controls, script: [{ wait: 1, set: { on: 'yes' } }] });
  }

  /* 文字预设：key 只能是单行、多行文字项；每项是（按钮上的字，换成的文字） */
  {
    definePage({
      ...base,
      controls: [...controls, { key: 'note', label: '备注', kind: 'multiline', init: '' }],
      presetTexts: { key: 'note', items: [['甲', 'a\nb']] },
    });
    definePage({ ...base, controls, presetTexts: { key: 'text', items: [['甲', 'a']] } });
    // @ts-expect-error 开关项不是文字项
    definePage({ ...base, controls, presetTexts: { key: 'on', items: [['甲', 'a']] } });
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, presetTexts: { key: 'colour', items: [['甲', 'a']] } });
    // @ts-expect-error 每项是两个字符串
    definePage({ ...base, controls, presetTexts: { key: 'text', items: [['甲']] } });
  }

  /* 预设取了没有的项、不是下拉分段的项 */
  {
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, preset: 'colour' });
    // @ts-expect-error 开关项没有选项，不能做预设
    definePage({ ...base, controls, preset: 'on' });
    definePage({ ...base, controls, preset: 'size' });
  }
}

/* 舞台写回值、指针的去处和点一下、预设圆点、舞台高度 */
{
  /* 舞台里 set 写回没有的项、类型不对的值 */
  {
    definePage({
      ...base,
      controls,
      Stage: ({ set }) => {
        // @ts-expect-error 项里没有 colour
        set({ colour: 'x' });
        // @ts-expect-error 开关项的值是布尔值
        set({ on: 'yes' });
        return null;
      },
    });
    definePage({
      ...base,
      controls,
      Stage: ({ set }) => {
        set({ on: true, size: 'a' });
        return null;
      },
    });
  }

  /* 指针的去处：target、away，或者带选择器的一处；写成别的、选择器不是字符串、取点的位置不是两个数都报错 */
  {
    const script = [
      { wait: 1, to: 'target' },
      { wait: 1, to: 'away' },
      { wait: 1, to: { sel: '[data-v="b"]' }, click: true },
      { wait: 1, to: { sel: 'button', at: [0.5, 0.6] }, press: true },
      { wait: 1, to: { at: [0.2, 0.5] } },
    ] as const;
    definePage({ ...base, controls, script });
    // @ts-expect-error 去处只能是 target、away 或带选择器的对象
    definePage({ ...base, controls, script: [{ wait: 1, to: 'nowhere' }] });
    // @ts-expect-error 选择器是字符串
    definePage({ ...base, controls, script: [{ wait: 1, to: { sel: 3 } }] });
    // @ts-expect-error 取点的位置是横、纵两个数
    definePage({ ...base, controls, script: [{ wait: 1, to: { sel: 'b', at: [0.5] } }] });
    // @ts-expect-error 选择器和取点的位置至少写一个
    definePage({ ...base, controls, script: [{ wait: 1, to: {} }] });
  }

  /* result（点下去以后组件写回的值）的项和值的类型也受检 */
  {
    definePage({
      ...base,
      controls,
      script: [{ wait: 1, click: true, result: { on: true } }],
    });
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, script: [{ wait: 1, click: true, result: { colour: 'x' } }] });
    // @ts-expect-error 开关项的值是布尔值
    definePage({ ...base, controls, script: [{ wait: 1, click: true, result: { on: 'yes' } }] });
  }

  /* click、press 是布尔值 */
  {
    // @ts-expect-error click 是布尔值
    definePage({ ...base, controls, script: [{ wait: 1, click: 'yes' }] });
    // @ts-expect-error press 是布尔值
    definePage({ ...base, controls, script: [{ wait: 1, press: 1 }] });
  }

  /* 预设圆点的 key 只能是下拉、分段项的选项值；值是颜色，或带线的一对 */
  {
    definePage({
      ...base,
      controls,
      preset: 'size',
      dots: { a: { fill: 'red', ring: 'blue' } },
    });
    // @ts-expect-error 选项里没有 zzz
    definePage({ ...base, controls, preset: 'size', dots: { zzz: 'red' } });
    // @ts-expect-error 圆点的颜色是字符串或 { fill, ring }
    definePage({ ...base, controls, preset: 'size', dots: { a: 3 } });
  }

  /* 舞台高度是数 */
  {
    definePage({ ...base, controls, stageHeight: 560 });
    // @ts-expect-error 高度是像素数，不是字符串
    definePage({ ...base, controls, stageHeight: 'tall' });
  }
}

/* 表单控件要的格式：多行的值、显示成有焦点、打开浮层、一个字一个字打出来 */
{
  const formControls = [
    { key: 'text', label: '文字', kind: 'multiline', init: '甲\n乙' },
    { key: 'on', label: '开', kind: 'switch', init: false },
  ] as const;

  /* 多行项的值是字符串；舞台、用法里读到的是字符串 */
  {
    definePage({
      ...base,
      controls: formControls,
      usage: (v) => v.text.toUpperCase(),
    });
    // @ts-expect-error 多行项的值是字符串，不能当数用
    definePage({ ...base, controls: formControls, usage: (v) => String(v.text * 2) });
    // @ts-expect-error 多行项的初值是字符串
    definePage({ ...base, controls: [{ key: 'a', label: 'a', kind: 'multiline', init: 3 }] });
  }

  /* typing：一个字一个字出现；项的名字必须是页面里的项 */
  {
    definePage({ ...base, controls: formControls, script: typing('text', 'abc') });
    // @ts-expect-error 页面里没有叫 txet 的项
    definePage({ ...base, controls: formControls, script: typing('txet', 'abc') });
  }

  /* focus、popup、restore、aim 的 move 的类型 */
  {
    definePage({
      ...base,
      controls: formControls,
      script: [
        { wait: 1, to: { sel: '.x', move: true }, focus: '.ll-input-el' },
        { wait: 1, press: true, popup: true, set: { on: true } },
        { wait: 1, set: { on: false }, restore: true, focus: false },
      ],
    });
    // @ts-expect-error focus 是选择器（字）或 false，不是布尔值 true
    definePage({ ...base, controls: formControls, script: [{ wait: 1, focus: true }] });
    // @ts-expect-error popup 是布尔值
    definePage({ ...base, controls: formControls, script: [{ wait: 1, popup: 'yes' }] });
    // @ts-expect-error restore 是布尔值
    definePage({ ...base, controls: formControls, script: [{ wait: 1, restore: 1 }] });
    definePage({
      ...base,
      controls: formControls,
      // @ts-expect-error move 是布尔值
      script: [{ wait: 1, to: { sel: '.x', move: 1 } }],
    });
    definePage({
      ...base,
      controls: formControls,
      // @ts-expect-error fast 是布尔值
      script: [{ wait: 1, to: { sel: '.x', fast: 1 } }],
    });
  }

  /* hover（靠悬停打开的：派发鼠标进入、离开）可以和 move 一起写，是布尔值 */
  {
    definePage({
      ...base,
      controls: formControls,
      script: [
        { wait: 1, to: { sel: '[data-tip="a"]', hover: true } },
        { wait: 1, to: { sel: '[data-tip="b"]', hover: true, move: true } },
        { wait: 1, to: { at: [0.5, 0.5], hover: true } },
        { wait: 1, to: 'away' },
      ],
    });
    definePage({
      ...base,
      controls: formControls,
      // @ts-expect-error hover 是布尔值
      script: [{ wait: 1, to: { sel: '.x', hover: 'yes' } }],
    });
  }
}

/* hidden 的项：不画调节的格子，值照旧在里面 */
{
  const withHidden = [
    { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
    { key: 'on', label: '开', kind: 'switch', init: false },
  ] as const;

  /* 脚本能换它、用法和舞台能读它，值是布尔值 */
  {
    definePage({
      ...base,
      controls: withHidden,
      usage: (v) => String(v.open),
      script: [{ wait: 1, set: { open: true } }],
    });
    // @ts-expect-error 开关的值是布尔值，脚本里不能写字
    definePage({ ...base, controls: withHidden, script: [{ wait: 1, set: { open: 'yes' } }] });
    definePage({
      ...base,
      // @ts-expect-error hidden 是布尔值
      controls: [{ key: 'a', label: 'a', kind: 'switch', init: false, hidden: 'yes' }],
    });
  }
}

/* 表可以没有、可以不止一张 */
{
  /* 表可以不写、给空的；一张表不用写组件名 */
  {
    definePage({ ...base, controls, tables: [] });
    definePage({ ...base, controls, tables: [table] });
  }

  /* 几张表时每张都要写组件名（named），写了才能通过类型检查 */
  {
    definePage({
      ...base,
      controls,
      tables: [named('Tabs', table), named('Tab', table)],
    });
    // @ts-expect-error 两张表都没写组件名
    definePage({ ...base, controls, tables: [table, table] });
    // @ts-expect-error 第二张没写组件名
    definePage({ ...base, controls, tables: [named('Tabs', table), table] });
  }
}

/* 条目：组件要有页面定义，整页的不带页面定义 */
{
  const page = definePage({ ...base, controls });
  /* 写全的通过；组件漏了页面定义、整页的带了页面定义，类型检查都报错 */
  {
    const ok: Entry[] = [
      { id: 'button', title: '按钮', States: () => null, page },
      { id: 'tokens', title: '变量', Whole: () => null },
    ];
    void ok;
    // @ts-expect-error 组件条目没有 page
    const noPage: ComponentEntry = { id: 'button', title: '按钮', States: () => null };
    void noPage;
    // @ts-expect-error 整页的条目不能带 page
    const whole: Entry = { id: 'tokens', title: '变量', Whole: () => null, page };
    void whole;
  }
}
