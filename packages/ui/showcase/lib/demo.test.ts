import { describe, expect, it } from 'vitest';
import type { Control, Step, Values } from '../pages/types';
import {
  copyBody,
  hasPointer,
  initialValues,
  isChanged,
  localPoint,
  resultMismatch,
  runStep,
  withCurrent,
} from './demo';

const controls: readonly Control[] = [
  {
    key: 'variant',
    label: '样式',
    kind: 'select',
    options: [
      ['soft', 'soft'],
      ['primary', 'primary'],
    ],
    init: 'primary',
  },
  { key: 'on', label: '开', kind: 'switch', init: false },
  { key: 'n', label: '数', kind: 'slider', min: 0, max: 10, init: 4 },
];

describe('各项的值', () => {
  it('初始值照 controls 里的 init', () => {
    expect(initialValues(controls)).toEqual({ variant: 'primary', on: false, n: 4 });
  });

  it('只要有一项和初始值不一样就算改过', () => {
    const init = initialValues(controls);
    expect(isChanged(controls, init, init)).toBe(false);
    expect(isChanged(controls, { ...init }, init)).toBe(false);
    expect(isChanged(controls, { ...init, on: true }, init)).toBe(true);
    expect(isChanged(controls, { ...init, n: 5 }, init)).toBe(true);
  });

  it('hidden 的项（演示和舞台之间传的状态，不画调节的格子）不算改过；值照旧在里面、初始值照常算', () => {
    const withOpen: readonly Control[] = [
      ...controls,
      { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
    ];
    const init = initialValues(withOpen);
    expect(init.open).toBe(false);
    expect(isChanged(withOpen, { ...init, open: true }, init)).toBe(false);
    expect(isChanged(withOpen, { ...init, open: true, on: true }, init)).toBe(true);
  });
});

describe('自动演示走一步', () => {
  const init = initialValues(controls);
  const script: readonly Step<Values>[] = [
    { wait: 100, to: 'target' },
    { wait: 100, set: { variant: 'soft' } },
    { wait: 100, set: { on: true } },
  ];

  it('每一轮的第一步先回到初始值', () => {
    const mid = { ...init, variant: 'soft', on: true };
    expect(runStep(script[0]!, 0, script.length, init, mid)).toBe(init);
    expect(runStep(script[0]!, 3, script.length, init, mid)).toBe(init);
    expect(runStep({ wait: 1, set: { n: 9 } }, 3, script.length, init, mid)).toEqual({
      ...init,
      n: 9,
    });
  });

  it('改几项，别的项接着上一步的值', () => {
    const after1 = runStep(script[1]!, 1, script.length, init, init);
    expect(after1).toEqual({ ...init, variant: 'soft' });
    expect(runStep(script[2]!, 2, script.length, init, after1)).toEqual({
      ...init,
      variant: 'soft',
      on: true,
    });
  });

  it('什么都不改的一步原样返回传进来的那一份', () => {
    const cur = { ...init, n: 7 };
    expect(runStep({ wait: 5 }, 1, script.length, init, cur)).toBe(cur);
  });
});

describe('点下去以后的值对不对', () => {
  const init = initialValues(controls);
  it('点之前的值加上 result 就是点之后的值时没有问题（没写 result 表示值不变）', () => {
    expect(resultMismatch(init, init, undefined)).toBeNull();
    expect(resultMismatch(init, { ...init, on: true }, { on: true })).toBeNull();
  });

  it('对不上时说出第一个对不上的项和两边的值：该变的没变、不该变的变了', () => {
    expect(resultMismatch(init, init, { on: true })).toEqual({
      key: 'on',
      expected: true,
      actual: false,
    });
    expect(resultMismatch(init, { ...init, n: 9 }, undefined)).toEqual({
      key: 'n',
      expected: init.n,
      actual: 9,
    });
  });
});

describe('假指针要不要出现', () => {
  it('脚本里有一步要指针挪到组件上或挪开才出现', () => {
    expect(
      hasPointer([
        { wait: 1, set: { n: 1 } },
        { wait: 1, to: 'target' },
      ]),
    ).toBe(true);
    expect(hasPointer([{ wait: 1, to: 'away' }])).toBe(true);
    expect(hasPointer([{ wait: 1, to: { sel: '[data-v="b"]' } }])).toBe(true);
    expect(hasPointer([{ wait: 1, to: { at: [0.2, 0.5] } }])).toBe(true);
  });

  it('只改值的脚本、没有脚本都不出现', () => {
    expect(
      hasPointer([
        { wait: 1, set: { n: 1 } },
        { wait: 1, press: true },
        { wait: 1, click: true },
      ]),
    ).toBe(false);
    expect(hasPointer([])).toBe(false);
    expect(hasPointer(undefined)).toBe(false);
  });
});

describe('下拉选项里补上当前值', () => {
  const options = [
    ['a', 'A'],
    ['b', 'B'],
  ] as const;
  it('当前值在选项里就原样；不在就补一项（值当名字），不改原来的数组', () => {
    expect(withCurrent(options, 'a')).toBe(options);
    expect(withCurrent(options, 'zzz')).toEqual([...options, ['zzz', 'zzz']]);
    expect(options).toHaveLength(2);
  });
});

describe('复制的内容', () => {
  it('引入和用法之间空一行；没有引入时只有用法', () => {
    expect(copyBody(`import { A } from 'x';`, '<A />')).toBe(`import { A } from 'x';\n\n<A />`);
    expect(copyBody('', '<A />')).toBe('<A />');
  });
});

describe('假指针的位置', () => {
  const host = { left: 100, top: 50, width: 800, height: 500 };
  const target = { left: 300, top: 150, width: 200, height: 100 };

  it('没有缩放时：目标框里按比例取的点，减去宿主的左上角', () => {
    expect(localPoint(target, { ...host, width: 800 }, 800, 0.66, 0.62)).toEqual({
      x: 300 + 132 - 100,
      y: 150 + 62 - 50,
    });
  });

  it('展示页放大 1.25 倍：屏幕上量的是放大的，除掉倍数才是宿主自己的坐标', () => {
    const p = localPoint(target, host, 640, 0.5, 0.5);
    expect(p.x).toBeCloseTo((300 + 100 - 100) / 1.25);
    expect(p.y).toBeCloseTo((150 + 50 - 50) / 1.25);
  });

  it('宿主量不出宽度（0、没有）时按没有缩放算', () => {
    const p = localPoint(target, host, 0, 0, 0);
    expect(p).toEqual({ x: 200, y: 100 });
  });
});
