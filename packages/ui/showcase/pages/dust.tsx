import { useEffect, useRef, useState } from 'react';
import { Button } from '../../src/controls';
import { edgeRun, fx } from '../../src/fx';
import { LitWin } from '../components/LitWin';
import { CATEGORY_HUE } from '../lib/stage-lit';
import { definePage, methodsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 星尘的页面定义：点了才有，所以交给用户玩，没有自动演示。
   舞台里点任意位置迸发；「汇聚」把一个窗口从星点聚出来，「消散」把它散成星点。
   星尘画在整屏的那张画布上（App 里的 .sc-fx），不在舞台里，所以舞台不放大。
   舞台里的窗口是光面的窗口（LitWin），所以舞台只留暗的底（plain） */

const controls = [
  { key: 'n', label: '粒子数', kind: 'slider', min: 6, max: 90, step: 2, init: 40 },
  { key: 'speed', label: '速度', kind: 'slider', min: 40, max: 320, step: 10, init: 170 },
  {
    key: 'ms',
    label: '汇聚时长',
    kind: 'slider',
    min: 500,
    max: 1800,
    step: 50,
    unit: ' ms',
    init: 950,
  },
] as const satisfies readonly Control[];
export type DustValues = ValuesOf<typeof controls>;

/** 用法的几行：数都取调节里当前的值。迸发的参数分行写：右边那一栏窄，写成一行会超出 */
export function dustUsage(v: DustValues): string {
  return [
    'fx.burst(x, y, {',
    `  n: ${v.n},`,
    `  speed: ${v.speed},`,
    '});',
    '',
    `await fx.assemble(rect, ${v.ms});`,
    '',
    'fx.scatter(rect);',
  ].join('\n');
}

function DustStage({ v }: { v: DustValues }) {
  const rectRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(true);
  const back = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(back.current), []);
  const rect = () => rectRef.current!.getBoundingClientRect();
  return (
    <div
      className="sp-dust"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        fx.burst(e.clientX, e.clientY, { n: v.n, speed: v.speed });
      }}
    >
      <LitWin
        ref={rectRef}
        hue={CATEGORY_HUE.fx}
        y="100%"
        className="sc-fx-win sc-fx-rect"
        style={{ visibility: shown ? 'visible' : 'hidden' }}
      >
        <i className="ll-edge" />
        <span>点击任意位置迸发</span>
      </LitWin>
      <div className="sp-dust-btns">
        <Button
          variant="glass"
          onClick={() => {
            const r = rect();
            setShown(false);
            void fx.assemble(r, v.ms).then(() => {
              setShown(true);
              edgeRun(rectRef.current);
            });
          }}
        >
          汇聚
        </Button>
        <Button
          variant="glass"
          onClick={() => {
            fx.scatter(rect());
            setShown(false);
            back.current = setTimeout(() => setShown(true), 1600);
          }}
        >
          消散
        </Button>
      </div>
    </div>
  );
}

export const dustPage = definePage({
  zoom: 1,
  controls,
  plain: true,
  related: ['sky'],
  Stage: DustStage,
  imports: () => `import { fx } from '@luoli/ui/fx';`,
  usage: dustUsage,
  styles: ['@luoli/ui/styles.css', '@luoli/ui/fx.css'],
  tables: [
    methodsTable<typeof fx, 'fx'>([
      {
        name: 'start',
        sig: 'fx.start(canvas, options)',
        type: '{ worker: Worker; scale?: () => number; seed?: number }',
      },
      {
        name: 'burst',
        sig: 'fx.burst(x, y, options?)',
        type: '{ n?: number; speed?: number }',
        def: 'n 30，speed 150',
      },
      { name: 'assemble', sig: 'fx.assemble(rect, ms?)', type: 'RectLike, number', def: '950' },
      { name: 'scatter', sig: 'fx.scatter(rect)', type: 'RectLike' },
      { name: 'size', sig: 'fx.size()', type: '' },
      { name: 'onResize', sig: 'fx.onResize(fn)', type: '() => void' },
    ]),
  ],
});
