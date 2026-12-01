/* 表单类各页共用的几项：调节里的「尺寸」「禁用」「出错」，和用法里 size 的写法。
   表单控件默认是 lg（高 32），所以用法里 size 是 lg 时不写。 */
export const sizeControl = {
  key: 'size',
  label: '尺寸',
  kind: 'seg',
  options: [
    ['sm', 'sm'],
    ['md', 'md'],
    ['lg', 'lg'],
  ],
  init: 'lg',
} as const;
export const disabledControl = {
  key: 'disabled',
  label: '禁用',
  kind: 'switch',
  init: false,
} as const;
export const invalidControl = {
  key: 'invalid',
  label: '出错',
  kind: 'switch',
  init: false,
} as const;

/** 用法里的 size：lg 是默认，不写；别的写出来 */
export const sizeAttr = (size: string): string | null => (size === 'lg' ? null : `size="${size}"`);
/** 舞台里传给控件的 size */
export const formSize = (size: string): 'sm' | 'md' | 'lg' =>
  size === 'sm' || size === 'md' ? size : 'lg';
