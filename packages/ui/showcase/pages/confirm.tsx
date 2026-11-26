import { useEffect, useRef, useState } from 'react';
import { ConfirmButton } from '../../src/controls';
import type { ButtonVariant, ConfirmButtonProps } from '../../src/controls';
import { IconCheck } from '../../src/icons';
import { VARIANT_DOTS } from './button';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 两步确认的页面定义：第一次点变成待确认的样子（danger、字换成确认文字），再点才执行，过了确认时限没点自己变回去。
   待确认的状态在组件里面，所以自动演示要真的点它（step.click）；执行了以后按钮旁边出来「已确认」，1.8 秒后收掉。
   舞台里的按钮用户自己也能点 */

const controls = [
  {
    key: 'variant',
    label: '样式',
    kind: 'select',
    options: [
      ['soft', 'soft'],
      ['primary', 'primary'],
      ['danger', 'danger'],
      ['glass', 'glass'],
      ['ghost', 'ghost'],
    ],
    init: 'soft',
  },
  { key: 'text', label: '文字', kind: 'text', init: '恢复默认布局' },
  { key: 'armedLabel', label: '确认文字', kind: 'text', init: '再点一次恢复' },
  {
    key: 'timeout',
    label: '确认时限',
    kind: 'slider',
    min: 1000,
    max: 6000,
    step: 500,
    unit: ' ms',
    init: 3000,
  },
] as const satisfies readonly Control[];
export type ConfirmValues = ValuesOf<typeof controls>;

/** 用法的几行：和默认值一样的属性不写（样式是 soft、确认文字是「再点一次」、时限 3000 毫秒） */
export function confirmUsage(v: ConfirmValues): string {
  return [
    '<ConfirmButton',
    v.variant !== 'soft' ? `  variant="${v.variant}"` : null,
    '  onConfirm={reset}',
    v.armedLabel !== '再点一次' ? `  armedLabel="${v.armedLabel}"` : null,
    v.timeout !== 3000 ? `  timeout={${v.timeout}}` : null,
    '>',
    `  ${v.text || '按钮'}`,
    '</ConfirmButton>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

function ConfirmStage({ v }: { v: ConfirmValues }) {
  const [done, setDone] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [shown, setShown] = useState(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div className="sp-confirm">
      <ConfirmButton
        variant={v.variant as ButtonVariant}
        armedLabel={v.armedLabel}
        timeout={v.timeout}
        onConfirm={() => {
          setDone((n) => n + 1);
          setShown(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setShown(false), 1800);
        }}
      >
        {v.text || '按钮'}
      </ConfirmButton>
      <span className="sp-confirm-ok" data-show={shown ? '' : undefined} data-n={done}>
        <IconCheck />
        已确认
      </span>
    </div>
  );
}

export const confirmPage = definePage({
  zoom: 2.2,
  controls,
  preset: 'variant',
  dots: VARIANT_DOTS,
  blurb: '须点击两次才执行',
  related: ['button', 'switch', 'dialog'],
  spot: () => 'rgba(229, 138, 138, 0.26)',
  script: [
    { wait: 900, to: { sel: 'button' } },
    { wait: 1000, click: true },
    { wait: 3800 },
    { wait: 700, click: true },
    { wait: 1000, click: true },
    { wait: 2400, set: { variant: 'ghost', text: '清除', armedLabel: '再点一次清除' } },
    { wait: 900, click: true },
    { wait: 1000, click: true },
    { wait: 2400, to: 'away' },
    { wait: 900, set: { variant: 'soft', text: '恢复默认布局', armedLabel: '再点一次恢复' } },
    { wait: 600 },
  ],
  Stage: ConfirmStage,
  imports: () => `import { ConfirmButton } from '@luoli/ui/controls';`,
  usage: confirmUsage,
  tables: [
    propsTable<ConfirmButtonProps>(
      [
        { name: 'onConfirm', type: '() => void' },
        { name: 'armedLabel', type: 'ReactNode', def: `'再点一次'` },
        { name: 'timeout', type: 'number', def: '3000' },
        {
          name: 'variant',
          type: `'soft' | 'primary' | 'danger' | 'glass' | 'ghost'`,
          def: `'soft'`,
        },
        { name: 'size', type: `'xs' | 'sm' | 'md' | 'lg'`, def: `'md'` },
      ],
      `Omit<ButtonProps, 'onClick' | 'pressed' | 'variant' | 'size'>`,
    ),
  ],
});
