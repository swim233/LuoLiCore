import { Skeleton } from '../../src/controls';
import type { SkeletonProps } from '../../src/controls';
import { indentLines, jsx } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 骨架条的页面定义：库里的骨架条是静态的（没有微光），只认形状（默认一条线、block 是一块占位的输入框），
   宽、高由用的地方定。形状是「线」时舞台里摆三行长短不一的线（100%、86%、62%，像一段正在加载的文字），
   「宽度」调的是这一组的整体宽度，「加高」是每一行加粗到 12；形状是 block 时是一块占位的输入框，「宽度」调它的宽，
   「加高」是 120（多行输入框的占位）。用法代码跟着舞台走（三行就写三行）。
   自动演示依次换宽度、加高、形状，一轮走完回到三行的线 */

const controls = [
  {
    key: 'shape',
    label: '形状',
    kind: 'seg',
    options: [
      ['line', '线'],
      ['block', 'block'],
    ],
    init: 'line',
  },
  { key: 'width', label: '宽度', kind: 'slider', min: 20, max: 100, step: 5, unit: '%', init: 100 },
  {
    key: 'height',
    label: '高度',
    kind: 'seg',
    options: [
      ['auto', '默认'],
      ['tall', '加高'],
    ],
    init: 'auto',
  },
] as const satisfies readonly Control[];
export type SkeletonValues = ValuesOf<typeof controls>;

/** 三行线各自的宽度（占这一组的宽度）：第一行满宽，不写 */
const LINES = [null, '86%', '62%'] as const;
/** 加高以后：线（默认高 6）每一行 12，block（默认高 34）120 */
const LINE_TALL = 12;
const BLOCK_TALL = 120;
/** 三行线之间的间距（写在包着它们的 div 上） */
const GAP = 10;

type SkelStyle = { width?: string; height?: number };
/** 线的一行：宽度、加高 */
const lineStyle = (width: string | null, tall: boolean): SkelStyle => ({
  ...(width ? { width } : {}),
  ...(tall ? { height: LINE_TALL } : {}),
});
/** block：整体宽度（不是 100% 才写）、加高 */
const blockStyle = (v: SkeletonValues): SkelStyle => ({
  ...(v.width !== 100 ? { width: `${v.width}%` } : {}),
  ...(v.height === 'tall' ? { height: BLOCK_TALL } : {}),
});
const orUndefined = (style: SkelStyle) => (Object.keys(style).length > 0 ? style : undefined);

/** 一个 <Skeleton>：没有要改的样式时不写 style，改一项写一行，改两项时 style 里一项一行 */
function skeletonJsx(style: SkelStyle, shape: 'block' | undefined, indent: number): string {
  const entries = Object.entries(style).map(
    ([k, val]) => `${k}: ${typeof val === 'string' ? `'${val}'` : val}`,
  );
  const attrs = [
    shape ? 'shape="block"' : null,
    entries.length === 1 ? `style={{ ${entries[0]} }}` : null,
  ].filter((a) => a !== null);
  if (entries.length < 2) return jsx('Skeleton', attrs, undefined, indent);
  return indentLines(
    [
      '<Skeleton',
      ...attrs.map((a) => `  ${a}`),
      '  style={{',
      ...entries.map((e) => `    ${e},`),
      '  }}',
      '/>',
    ],
    indent,
  ).join('\n');
}

/** 用法的几行：线是三行（包在一个 div 里，整体宽度不是 100% 才写 width）；block 是一块 */
export function skeletonUsage(v: SkeletonValues): string {
  if (v.shape === 'block') return skeletonJsx(blockStyle(v), 'block', 0);
  const tall = v.height === 'tall';
  return [
    '<div',
    '  style={{',
    "    display: 'grid',",
    `    gap: ${GAP},`,
    ...(v.width !== 100 ? [`    width: '${v.width}%',`] : []),
    '  }}',
    '>',
    ...LINES.map((w) => skeletonJsx(lineStyle(w, tall), undefined, 2)),
    '</div>',
  ].join('\n');
}

export const skeletonPage = definePage({
  zoom: 2.2,
  blurb: '内容加载前的占位',
  controls,
  preset: 'shape',
  related: ['empty', 'notice', 'input'],
  script: [
    { wait: 1500, set: { width: 60 } },
    { wait: 1700, set: { height: 'tall' } },
    { wait: 1700, set: { shape: 'block', width: 100, height: 'auto' } },
    { wait: 1700, set: { height: 'tall' } },
    { wait: 1700, set: { width: 60 } },
    { wait: 1700, set: { shape: 'line', width: 100, height: 'auto' } },
    { wait: 1000 },
  ],
  Stage: ({ v }) => (
    <div className="sp-skel-row">
      {v.shape === 'block' ? (
        <Skeleton shape="block" style={orUndefined(blockStyle(v))} />
      ) : (
        <div
          style={{
            display: 'grid',
            gap: GAP,
            width: v.width !== 100 ? `${v.width}%` : undefined,
          }}
        >
          {LINES.map((w) => (
            <Skeleton key={w ?? '100%'} style={orUndefined(lineStyle(w, v.height === 'tall'))} />
          ))}
        </div>
      )}
    </div>
  ),
  imports: () => `import { Skeleton } from '@luoli/ui/controls';`,
  usage: skeletonUsage,
  tables: [
    propsTable<SkeletonProps>(
      [{ name: 'shape', type: `'block'` }],
      'HTMLAttributes<HTMLSpanElement>',
    ),
  ],
});
