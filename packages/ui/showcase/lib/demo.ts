import type { Control, Step, Values } from '../pages/types';

/* 组件页预览里的纯逻辑：各项的初始值、改过没有、自动演示走一步以后的值、复制的内容、假指针要不要出现、假指针的位置。
   不碰 DOM、不用 React，测试在 demo.test.ts。 */

/** 各项的初始值（照 controls 里写的 init） */
export function initialValues(controls: readonly Control[]): Values {
  const values: Record<string, string | number | boolean> = {};
  for (const c of controls) values[c.key] = c.init;
  return values;
}

/** 有哪一项和初始值不一样（「恢复默认」改过以后才能点）。不出现在调节格子里的项（hidden）不算：那是演示和舞台之间传的状态 */
export function isChanged(controls: readonly Control[], v: Values, init: Values): boolean {
  return controls.some((c) => !c.hidden && v[c.key] !== init[c.key]);
}

/** 脚本第 index 步（从 0 数起，到头了接着从头）走完以后各项的值：每一轮的第一步先回到初始值，再套上这一步要改的项。
    这一步什么都不改时原样返回传进来的那一份（调的人拿它设状态就不会白渲染一次） */
export function runStep(
  step: Step<Values>,
  index: number,
  length: number,
  init: Values,
  current: Values,
): Values {
  const start = index % length === 0 ? init : current;
  if (!step.set) return start;
  const next: Record<string, string | number | boolean> = { ...start };
  for (const [key, value] of Object.entries(step.set)) if (value !== undefined) next[key] = value;
  return next;
}

/** 点下去以后，真的值和脚本里写的对不对：before 是点之前的值，result 是这一步写的、点下去以后组件写回的项。
    不一样时返回第一个对不上的项和两边的值，一样时返回 null（开发时由自动演示检查，见 useAutoDemo） */
export function resultMismatch(
  before: Values,
  actual: Values,
  result: Partial<Values> | undefined,
): { key: string; expected: unknown; actual: unknown } | null {
  const expected: Record<string, unknown> = { ...before };
  for (const [key, value] of Object.entries(result ?? {}))
    if (value !== undefined) expected[key] = value;
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!Object.is(expected[key], actual[key]))
      return { key, expected: expected[key], actual: actual[key] };
  }
  return null;
}

/** 脚本里有没有「指针挪到组件上或挪开」的步：一步都没有的页（能量槽只改值）不显示假指针，免得它停在一个角上没事干 */
export function hasPointer(script: readonly Step<Values>[] | undefined): boolean {
  return script?.some((s) => s.to !== undefined) ?? false;
}

/** 下拉选择的选项：当前值不在里面时补上一项（值当名字），免得舞台里选了调节的格子没有的项时格子里显示成空 */
export function withCurrent(
  options: readonly (readonly [value: string, label: string])[],
  value: string,
): readonly (readonly [string, string])[] {
  return options.some(([v]) => v === value) ? options : [...options, [value, value]];
}

/** 复制出来的内容：引入加用法，贴进文件就能用；没有引入的只有用法 */
export function copyBody(imports: string, usage: string): string {
  return imports ? `${imports}\n\n${usage}` : usage;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** 假指针在宿主元素（舞台外面那一层）里的位置：目标框里按比例（fx、fy，0 到 1）取一个点。
    屏幕上量出来的框是放大以后的（展示页自己的缩放，加上舞台里组件的放大），宿主的 offsetWidth 是放大以前的，
    两者的比就是展示页现在缩放的倍数，除掉它得到宿主自己的坐标（指针用 transform 摆在这个坐标系里）。
    舞台里组件的放大不用另外算：目标框是在屏幕上量的，已经带着它 */
export function localPoint(
  target: Box,
  host: Box,
  hostWidth: number,
  fx: number,
  fy: number,
): { x: number; y: number } {
  const ratio = host.width / hostWidth;
  const k = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  return {
    x: (target.left + target.width * fx - host.left) / k,
    y: (target.top + target.height * fy - host.top) / k,
  };
}
