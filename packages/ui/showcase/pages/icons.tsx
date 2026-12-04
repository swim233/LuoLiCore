import type { IconProps } from '../../src/icons';
import { ICON_LIST, iconOf } from './icon-list';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 图标的页面定义：没有单个组件，22 个图标各是一个 React 组件，画布大小跟着字号（1em）、颜色跟着文字颜色（currentColor）。
   舞台里一个放大的图标；选哪一个、多大（字号）、什么颜色（文字颜色）都能调。自动演示隔一会儿换一个图标 */

const COLORS = [
  ['fg', '默认', ''],
  ['accent', 'accent', 'var(--ll-accent)'],
  ['star', 'star', 'var(--ll-star)'],
  ['danger', 'danger', 'var(--ll-danger)'],
] as const;

const controls = [
  {
    key: 'icon',
    label: '图标',
    kind: 'select',
    options: ICON_LIST.map(([name]) => [name, name] as const),
    init: 'IconCheck',
  },
  { key: 'size', label: '字号', kind: 'slider', min: 12, max: 64, step: 2, unit: ' px', init: 32 },
  {
    key: 'color',
    label: '颜色',
    kind: 'select',
    options: COLORS.map(([id, label]) => [id, label] as const),
    init: 'fg',
  },
] as const satisfies readonly Control[];
export type IconsValues = ValuesOf<typeof controls>;

const colorOf = (id: string) => COLORS.find(([c]) => c === id)?.[2] ?? '';

/** 引入的一行 */
export function iconsImports(v: IconsValues): string {
  return `import { ${v.icon} } from '@luoli/ui/icons';`;
}

/** 用法的几行：图标的大小是 1em，所以大小、颜色都写在外面套的那一层上；颜色是默认的不写 */
export function iconsUsage(v: IconsValues): string {
  const color = colorOf(v.color);
  return [
    color ? '<span style={{' : `<span style={{ fontSize: ${v.size} }}>`,
    ...(color ? [`  fontSize: ${v.size},`, `  color: '${color}',`, '}}>'] : []),
    `  <${v.icon} />`,
    '</span>',
  ].join('\n');
}

/** 自动演示依次换到的图标，和换成的颜色（跟着文字颜色走） */
const SEQUENCE = [
  ['IconX', 'fg'],
  ['IconSearch', 'fg'],
  ['IconEye', 'fg'],
  ['IconPlus', 'fg'],
  ['IconMore', 'fg'],
  ['IconAlert', 'star'],
  ['IconInfo', 'star'],
  ['IconArrange', 'accent'],
  ['IconChevronDown', 'accent'],
  ['IconGrip', 'fg'],
  ['Star4', 'star'],
  ['IconCheck', 'fg'],
] as const;

export const iconsPage = definePage({
  zoom: 3,
  controls,
  related: ['icon-button', 'chevron', 'button'],
  spot: (v) =>
    v.color === 'star'
      ? 'rgba(233, 201, 135, 0.26)'
      : v.color === 'danger'
        ? 'rgba(229, 138, 138, 0.28)'
        : 'rgba(138, 156, 240, 0.3)',
  script: [
    ...SEQUENCE.map(([icon, color], i) => ({ wait: i === 0 ? 1200 : 1150, set: { icon, color } })),
    { wait: 1000 },
  ],
  Stage: ({ v }) => {
    const Icon = iconOf(v.icon);
    return (
      <span
        className="sp-icon-stage"
        style={{ fontSize: v.size, color: colorOf(v.color) || undefined }}
      >
        <Icon />
      </span>
    );
  },
  imports: iconsImports,
  usage: iconsUsage,
  tables: [
    propsTable<IconProps>(
      [
        { name: 'width', type: 'number | string', def: `'1em'` },
        { name: 'height', type: 'number | string', def: `'1em'` },
      ],
      'SVGProps<SVGSVGElement>',
    ),
  ],
});
