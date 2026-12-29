import { describe, expect, it } from 'vitest';
import { positionerInContainer } from './grow-math';

describe('浮层放在别的元素里时 Positioner 的行内样式', () => {
  const el = {};
  it('给了 container（元素）就一开始写成 absolute', () => {
    expect(positionerInContainer(el)).toEqual({ position: 'absolute' });
    expect(positionerInContainer(el, 'absolute')).toEqual({ position: 'absolute' });
  });
});
