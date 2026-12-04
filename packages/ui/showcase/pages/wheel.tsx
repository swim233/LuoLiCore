import { useEffect, useRef } from 'react';
import { installWheel } from '../../src/scroll';
import type { InstallWheelOptions } from '../../src/scroll';
import { setWheelEase } from '../lib/wheel-demo';
import { jsxOpen } from './jsx';
import { definePage, methodsTable, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 滚轮缓动的页面定义：installWheel 整个页面只装一份（展示页启动时已经装上），所以舞台里不再装，只摆一个能滚的框。
   演示：往框上派发合成的滚轮事件（库的监听挂在 document 上，认的是事件本身，不要求是真的鼠标：查过，接得了），
   每「滚一格」派发一个 deltaY 100 的事件，内容带着缓动滑过去；关掉缓动时（库没有监听）改成直接挪 scrollTop，对着看原生的样子。
   用户自己的滚轮、按键、按下鼠标，库的缓动自己放手。滚了几格放在一个不出现在调节格子里的项上（notch，hidden）：变大一格往下滚，变小一格往上滚。
   能调：缓动开不开（它管整个展示页，离开这一页要恢复成开）、滚到头以后接着滚谁（框上的 overscroll-behavior：contain 停住，auto 带动外层）。
   滚动条的样式（.ll-scrollbar）加在框上，用法里带着。
   不放大（zoom 1）：库的 installWheel 不认 CSS zoom（放大 1.4 倍时缓动滑 100 像素、原生只滚 71 像素），这一页正是让人开着关着对比的；
   和悬停高亮页一个原因，框自己做大一些。顶栏的缩放不是 100% 时同样有这个偏差（库的问题）。 */

const controls = [
  { key: 'ease', label: '缓动', kind: 'switch', init: true },
  {
    key: 'edge',
    label: '滚动边界',
    kind: 'seg',
    options: [
      ['contain', 'contain'],
      ['auto', 'auto'],
    ],
    init: 'contain',
  },
  { key: 'notch', label: '滚动格数', kind: 'slider', min: 0, max: 4, init: 0, hidden: true },
] as const satisfies readonly Control[];
export type WheelValues = ValuesOf<typeof controls>;

const LINES = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行`);
/** 一格滚轮的 deltaY（像素），格与格之间隔多久（毫秒） */
const NOTCH = 100;
const GAP_MS = 70;

/** 用法的几行：装一次，要移除时调返回的函数；滚动区加 ll-scrollbar；滚到头想停在这里时给滚动区的样式写 overscrollBehavior: 'contain' */
export function wheelUsage(v: WheelValues): string {
  const contain = v.edge === 'contain';
  return [
    'const off = installWheel();',
    '',
    ...(contain
      ? ['const contain = {', "  overscrollBehavior: 'contain',", '} as const;', '']
      : []),
    ...jsxOpen('div', ['className="ll-scrollbar"', ...(contain ? ['style={contain}'] : [])]),
    '  …',
    '</div>',
    '',
    '// 移除',
    'off();',
  ].join('\n');
}

function WheelStage({ v }: { v: WheelValues }) {
  const box = useRef<HTMLDivElement>(null);
  /* 开关管的是整个展示页的滚轮缓动：离开这一页（舞台卸载）恢复成开 */
  useEffect(() => {
    setWheelEase(v.ease);
    return () => setWheelEase(true);
  }, [v.ease]);
  /* 滚动格数变了：往下滚一格、往上滚几格。缓动开着发合成的滚轮事件，关着直接挪 */
  const seen = useRef<number>(v.notch);
  useEffect(() => {
    const el = box.current;
    const from = seen.current;
    seen.current = v.notch;
    if (!el || v.notch === from) return;
    const n = Math.abs(v.notch - from);
    const sign = v.notch > from ? 1 : -1;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (let i = 0; i < n; i += 1)
      timers.push(
        setTimeout(() => {
          if (v.ease) {
            const r = el.getBoundingClientRect();
            el.dispatchEvent(
              new WheelEvent('wheel', {
                deltaY: sign * NOTCH,
                deltaMode: 0,
                bubbles: true,
                cancelable: true,
                clientX: r.left + r.width / 2,
                clientY: r.top + r.height / 2,
              }),
            );
          } else el.scrollTop += sign * NOTCH;
        }, i * GAP_MS),
      );
    return () => timers.forEach(clearTimeout);
  }, [v.notch, v.ease]);
  return (
    <div
      ref={box}
      className="sp-wheel-box ll-scrollbar"
      data-edge={v.edge}
      data-demo="wheel-box"
      tabIndex={0}
    >
      {LINES.map((t) => (
        <p key={t}>{t}</p>
      ))}
    </div>
  );
}

export const wheelPage = definePage({
  zoom: 1,
  stageHeight: 420,
  controls,
  blurb: '滚轮滚动带缓动',
  related: ['pane', 'vlog', 'glide'],
  script: [
    { wait: 900, to: { sel: '.sp-wheel-box' } },
    { wait: 1100, set: { notch: 1 } },
    { wait: 1100, set: { notch: 2 } },
    { wait: 1100, set: { notch: 3 } },
    { wait: 1100, set: { notch: 4 } },
    { wait: 900 },
    { wait: 1100, set: { notch: 3 } },
    { wait: 1100, set: { notch: 2 } },
    { wait: 1100, set: { notch: 1 } },
    { wait: 1100, set: { notch: 0 } },
    { wait: 1000, to: 'away' },
  ],
  Stage: WheelStage,
  imports: () => `import { installWheel } from '@luoli/ui/scroll';`,
  usage: wheelUsage,
  tables: [
    named(
      'installWheel',
      methodsTable<typeof installWheel, 'installWheel'>([
        {
          name: 'installWheel',
          sig: 'installWheel(options?): () => void',
          type: 'InstallWheelOptions',
        },
      ]),
    ),
    named(
      'InstallWheelOptions',
      propsTable<InstallWheelOptions>([{ name: 'busy', type: '() => boolean', def: '从不忙' }]),
    ),
  ],
});
