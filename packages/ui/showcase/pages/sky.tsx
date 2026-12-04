import { useEffect } from 'react';
import { sky } from '../../src/fx';
import type { SkyOptions } from '../../src/fx';
import { definePage, methodsTable, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 背景星空的页面定义：它不是舞台里的组件，是整页垫在最底下的那张画布（App 里的 .sc-sky，平时藏着并停住，只有这一页露出来），
   同一张画布只能启动一次，所以舞台里不再开一份：舞台透明（clear），透出后面的星空，像一扇看得见后面的窗。
   自己一直在动，不写脚本。能调的只有「停住」（sky.hold）；现在的状态（运行中、已停住、静态）写在舞台右上角（status）。
   离开这一页（换页、切标签）舞台卸载，停住恢复成没停住；App 在不在这一页的开关（放开、停住）另管着整页的星空。 */

const controls = [
  { key: 'hold', label: '停住', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type SkyValues = ValuesOf<typeof controls>;

/** 用法的几行：停住了才写 hold */
export function skyUsage(v: SkyValues): string {
  return [
    'sky.start(canvas, {',
    '  narrow: () => narrow,',
    '  lowPower,',
    '});',
    ...(v.hold ? ['', 'sky.hold(true);'] : []),
  ].join('\n');
}

function SkyStage({ v }: { v: SkyValues }) {
  useEffect(() => {
    sky.hold(v.hold);
    /* 离开舞台：恢复成没停住（App 随后按在不在这一页再定一次） */
    return () => sky.hold(false);
  }, [v.hold]);
  /* 舞台中间留空给星空；现在的状态写在右上角（页面定义的 status） */
  return null;
}

export const skyPage = definePage({
  zoom: 1,
  controls,
  clear: true,
  status: (v, motion) => (!motion ? '静态' : v.hold ? '已停住' : '运行中'),
  blurb: '页面底层的星空画布',
  related: ['dust'],
  Stage: SkyStage,
  imports: () => `import { sky } from '@luoli/ui/fx';`,
  usage: skyUsage,
  tables: [
    named(
      'sky',
      methodsTable<typeof sky, 'sky'>([
        {
          name: 'start',
          sig: 'sky.start(canvas, options)',
          type: 'HTMLCanvasElement, SkyOptions',
        },
        { name: 'size', sig: 'sky.size()', type: '' },
        { name: 'hold', sig: 'sky.hold(on)', type: 'boolean' },
        { name: 'sync', sig: 'sky.sync()', type: '' },
      ]),
    ),
    named(
      'SkyOptions',
      propsTable<SkyOptions>([
        { name: 'narrow', type: '() => boolean' },
        { name: 'lowPower', type: 'boolean' },
        { name: 'fps', type: 'number', def: '30' },
        { name: 'worker', type: 'Worker', def: '库自己建' },
        { name: 'colors', type: 'SkyColors', def: '读 CSS 变量' },
        { name: 'seed', type: 'number', def: '随机' },
      ]),
    ),
  ],
});
