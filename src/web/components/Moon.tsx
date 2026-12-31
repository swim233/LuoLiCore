import type { CSSProperties } from 'react';
import { STAR_PATH } from '@luoli/ui/icons';

/** 弯月：大圆去掉一个偏上偏右的小圆（viewBox -50 -50 100 100），图形在正中 */
export const MOON_PATH =
  'M33.37 17.50A35.84 35.84 0 1 1 -7.16 -35.18A33.60 33.60 0 0 0 33.37 17.50Z';

/** 平常是弯月，在回复是四角星，出错是红的星，离线是暗下去的弯月，和核心服务断了是红的弯月 */
export type MoonLook = 'moon' | 'star' | 'error' | 'offline' | 'down';

/* 洛璃的记号：弯月和四角星叠在一处，换的时候一个转着缩小淡掉、一个转着长出来，只走一次，没有循环的动画。
   只是装饰，状态要在旁边用字写出来。样式在 styles/shell.css（.moon） */
export function Moon({ look = 'moon', size = 20 }: { look?: MoonLook; size?: number }) {
  return (
    <span
      className="moon"
      data-look={look}
      style={{ '--moon': `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <svg className="moon-m" viewBox="-50 -50 100 100">
        <path d={MOON_PATH} />
      </svg>
      <svg className="moon-x" viewBox="-50 -50 100 100">
        <path d={STAR_PATH} />
      </svg>
    </span>
  );
}
