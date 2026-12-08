import { useEffect, useRef } from 'react';
import type { HTMLAttributes } from 'react';
import { clamp } from '../util';
import { cx } from './cx';
import { NO_PREV, shouldShine } from './meter-shine';

export interface MeterProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** 0 到 1（超出的截到这个范围，不是数的当 0） */
  value: number;
  /** 色调：不写是部件色（--ll-meter-c，不写取窗口的光的颜色）；danger 是危险色 */
  tone?: 'danger';
  /** 高度：不写是 3；xs 是行下的细条，高 2 */
  size?: 'xs';
  /** 念出来的名字（aria-label） */
  label?: string;
}

/* 能量槽：细的一条（高 3）。宽度的变化是 CSS 的过渡（0.9 秒）；数值变大时给光的那一层写 data-run（先去掉、强制回流、再加上，重新扫一次），
   第一次渲染不扫；扫光是装饰性的动画，动画关掉时 CSS 不放。样式见 controls/meter.css */
export function Meter({ value, tone, size, label = '', className, ...rest }: MeterProps) {
  const shine = useRef<HTMLDivElement>(null);
  const prev = useRef(NO_PREV);
  const f = clamp(value || 0, 0, 1);
  useEffect(() => {
    const up = shouldShine(prev.current, f);
    prev.current = f;
    const s = shine.current;
    if (up && s) {
      s.removeAttribute('data-run');
      void s.offsetWidth;
      s.setAttribute('data-run', '');
    }
  }, [f]);
  return (
    <div
      className={cx('ll-meter', className)}
      data-tone={tone}
      data-size={size}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(f * 100)}
      aria-label={label}
      {...rest}
    >
      <div className="ll-meter-fill" style={{ width: (f * 100).toFixed(2) + '%' }} />
      <div className="ll-meter-shine" ref={shine} />
    </div>
  );
}

export interface StackSegment {
  /** 这一段的份量（各段加起来是整条的 100%，除非给了 total） */
  value: number;
  /** 这一段的颜色（任何 CSS 颜色）；不写按顺序取部件色的几种深浅：100%、58%、30%、18% */
  color?: string;
  /** 这一段的名字（悬停看） */
  label?: string;
}

export interface StackProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  segments: readonly StackSegment[];
  /** 整条代表的总量；不写取各段加起来 */
  total?: number;
  /** 念出来的名字（aria-label） */
  label?: string;
}

const DEPTH = [100, 58, 30, 18];

/* 拼起来的横条：高 8，几段各占一个比例、各一种深浅（比例和颜色由用的地方给）。样式见 controls/meter.css */
export function Stack({ segments, total, label, className, ...rest }: StackProps) {
  const sum = total ?? segments.reduce((n, s) => n + Math.max(0, s.value || 0), 0);
  return (
    <div className={cx('ll-stack', className)} role="img" aria-label={label} {...rest}>
      {segments.map((s, i) => (
        <i
          key={i}
          className="ll-stack-seg"
          title={s.label}
          style={{
            width: sum > 0 ? `${((Math.max(0, s.value || 0) / sum) * 100).toFixed(2)}%` : 0,
            background:
              s.color ??
              `color-mix(in srgb, var(--ll-meter-c, var(--ll-lit-hue)) ${DEPTH[Math.min(i, DEPTH.length - 1)]}%, transparent)`,
          }}
        />
      ))}
    </div>
  );
}
