import type { HTMLAttributes } from 'react';
import { cx } from './cx';
import { formatTime, formatTimeAt, fullTime, validTime } from './time';

export interface TimeProps extends Omit<HTMLAttributes<HTMLTimeElement>, 'children'> {
  /** 时间：毫秒时间戳或 Date */
  value: number | Date;
  /** 「现在」：不写取当前时间（页面上跨过零点要重画时由用的地方传） */
  now?: number | Date;
  /** 带钟点：昨天的写「昨天 21:05」（不写是「昨天」）。时间线里的消息、事件用；列表行右上角不用 */
  clock?: boolean;
}

/* 时间：11、最淡、等宽数字、界面字体、不换行；写法两种（time.ts 的 formatTime，clock 时是 formatTimeAt）。悬停看完整的年月日时分秒。样式见 controls/title.css。
   时间无效（NaN、无效的 Date）时渲染一个空的 <time>，没有 dateTime 和悬停的字，不抛错 */
export function Time({ value, now, clock, className, ...rest }: TimeProps) {
  const ok = validTime(value);
  return (
    <time
      className={cx('ll-time', className)}
      dateTime={ok ? new Date(value).toISOString() : undefined}
      title={ok ? fullTime(value) : undefined}
      {...rest}
    >
      {(clock ? formatTimeAt : formatTime)(value, now)}
    </time>
  );
}
