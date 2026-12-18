import { Avatar } from '../../src/controls';
import type { AvatarProps } from '../../src/controls';
import { jsx } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 头像的页面定义：只是摆着看的，没有指针。颜色由用的地方给（面板里按会话算），所以这里给几个预设的名字和各自的颜色；
   自动演示换名字（汉字、字母、命令行的 >_）、换四种直径（80 是资料卡的头部）、再换成一张图（图加载失败退回首字，在「全部状态」里看） */

/** [选项值, 选项上的字, 名字, 颜色, 光的颜色（颜色的 rgb，透明度 0.3）] */
export const WHO = [
  ['0', '蓝', '星空观测站', 'var(--ll-who-0)', 'rgba(143, 180, 255, 0.3)'],
  ['1', '绿', '读书会', 'var(--ll-who-1)', 'rgba(159, 224, 200, 0.3)'],
  ['2', '粉', 'Nori', 'var(--ll-who-2)', 'rgba(242, 167, 195, 0.3)'],
  ['3', '紫', '小明', 'var(--ll-who-3)', 'rgba(195, 166, 255, 0.3)'],
] as const;

/** 演示用的图：一张内嵌的图，不用联网 */
export const DEMO_SRC =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 34 34'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='%2353e9f1'/><stop offset='1' stop-color='%236a5cff'/></linearGradient></defs><rect width='34' height='34' fill='url(%23g)'/><circle cx='17' cy='14' r='5' fill='white' fill-opacity='.85'/><path d='M7 30c2-7 18-7 20 0z' fill='white' fill-opacity='.85'/></svg>";

const controls = [
  {
    key: 'who',
    label: '颜色',
    kind: 'seg',
    options: WHO.map(([id, label]) => [id, label] as const),
    init: '0',
  },
  {
    key: 'size',
    label: '直径',
    kind: 'seg',
    options: [
      ['22', '22'],
      ['28', '28'],
      ['34', '34'],
      ['80', '80'],
    ],
    init: '34',
  },
  { key: 'image', label: '有图', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type AvatarValues = ValuesOf<typeof controls>;

const who = (id: string) => WHO.find(([k]) => k === id) ?? WHO[0];

/** 用法的几行：直径是 34（默认）的不写 size；颜色是用的地方给的（面板里按会话 id 取） */
export function avatarUsage(v: AvatarValues): string {
  const [, , name, color] = who(v.who);
  return jsx(
    'Avatar',
    [
      `name="${name}"`,
      v.image ? 'src={url}' : null,
      `color="${color}"`,
      v.size !== '34' ? `size={${v.size}}` : null,
    ].filter((a) => a !== null),
  );
}

export const avatarPage = definePage({
  zoom: 2.6,
  blurb: '会话、联系人的头像',
  controls,
  preset: 'who',
  dots: {
    '0': 'var(--ll-who-0)',
    '1': 'var(--ll-who-1)',
    '2': 'var(--ll-who-2)',
    '3': 'var(--ll-who-3)',
  },
  related: ['row', 'tag', 'title'],
  glow: (v) => who(v.who)[4],
  script: [
    { wait: 1300, set: { who: '1' } },
    { wait: 1300, set: { who: '2' } },
    { wait: 1300, set: { who: '3' } },
    { wait: 1200, set: { size: '28' } },
    { wait: 1200, set: { size: '22' } },
    { wait: 1200, set: { size: '80' } },
    { wait: 1200, set: { size: '34', image: true } },
    { wait: 1800, set: { image: false, who: '0' } },
    { wait: 1000 },
  ],
  Stage: ({ v }) => {
    const [, , name, color] = who(v.who);
    return (
      <Avatar
        name={name}
        color={color}
        size={Number(v.size) as 22 | 28 | 34 | 80}
        src={v.image ? DEMO_SRC : undefined}
      />
    );
  },
  imports: () => `import { Avatar } from '@luoli/ui/controls';`,
  usage: avatarUsage,
  tables: [
    propsTable<AvatarProps>(
      [
        { name: 'name', type: 'string' },
        { name: 'src', type: 'string' },
        { name: 'color', type: 'string', def: `'var(--ll-who-0)'` },
        { name: 'size', type: '22 | 28 | 34 | 80', def: '34' },
        { name: 'mark', type: 'string' },
      ],
      `Omit<HTMLAttributes<HTMLSpanElement>, 'children'>`,
    ),
  ],
});
