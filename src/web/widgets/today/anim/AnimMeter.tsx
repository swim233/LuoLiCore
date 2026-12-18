import { useEffect, useRef } from 'react';
import { useAnim, useTw } from './engine';
import type { Cue } from './cues';

/* 今日概况里的横条：宽度不走 CSS 的过渡（库的 Meter 是 0.9 秒的过渡，更新时才有、入场时没有），按引擎逐帧写。样式用库的 .ll-meter。
   入场以前是空的（只有底）；入场时从 0 伸到该有的宽，新数据来了从当前宽走到新的宽。
   扫光的规矩同库的 Meter（controls/meter-shine.ts）：变长时一道光从左扫到右，第一次渲染不扫，不变、变小也不扫；入场时从 0 伸长算变长，扫一次。
   扫光是库里 .ll-meter-shine 的样式，动画关掉时 CSS 不放。 */

/** 变长时在光的那一层上扫一次（先去掉 data-run、强制回流、再加上，重新扫）。target 是这一刻该有的宽（入场以前是 0）；第一次渲染不扫 */
function useShine(target: number) {
  const ref = useRef<HTMLDivElement>(null);
  const prev = useRef(-1);
  useEffect(() => {
    const up = prev.current >= 0 && target > prev.current;
    prev.current = target;
    const el = ref.current;
    if (up && el) {
      el.removeAttribute('data-run');
      void el.offsetWidth;
      el.setAttribute('data-run', '');
    }
  }, [target]);
  return ref;
}

/** value 是 0 到 1 */
export function AnimMeter({
  value,
  cue,
  size,
  className,
  label = '',
}: {
  value: number;
  cue: Cue;
  size?: 'xs';
  className?: string;
  label?: string;
}) {
  const clock = useAnim();
  const f = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  const w = useTw(clock, f, cue, clock.tl.upd.bar);
  const shine = useShine(w.tw.pre ? 0 : f);
  return (
    <div
      className={className ? `ll-meter ${className}` : 'll-meter'}
      data-size={size}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(f * 100)}
      aria-label={label}
    >
      <div
        className="ll-meter-fill"
        style={{ width: (w.v * 100).toFixed(2) + '%', transition: 'none' }}
      />
      <div className="ll-meter-shine" ref={shine} />
    </div>
  );
}

/** 拼起来的横条：库的 Stack 换成逐帧写的宽度（库的 Stack 没有扫光，这里整条按入场时从空到满扫一次，同样的规矩）。
    几段（回复、摘要、整理记忆、描述图片、合并记忆）的颜色由用的地方给；入场时各段一起从 0 伸长；新数据来了各段从当前宽走到新的宽（整条的满度不变，不再扫）。 */
export function AnimStack({
  segments,
  label,
}: {
  segments: readonly { value: number; label: string; color: string; seg: Cue }[];
  label: string;
}) {
  const clock = useAnim();
  const sum = segments.reduce((n, s) => n + Math.max(0, s.value || 0), 0);
  const shine = useShine(clock.started && sum > 0 ? 1 : 0);
  return (
    <div className="ll-stack tf-stack" role="img" aria-label={label}>
      {segments.map((s, i) => (
        <AnimSeg
          key={i}
          frac={sum > 0 ? Math.max(0, s.value || 0) / sum : 0}
          label={s.label}
          color={s.color}
          cue={s.seg}
        />
      ))}
      <div className="ll-meter-shine" ref={shine} />
    </div>
  );
}
function AnimSeg({
  frac,
  label,
  color,
  cue,
}: {
  frac: number;
  label: string;
  color: string;
  cue: Cue;
}) {
  const clock = useAnim();
  const w = useTw(clock, frac, cue, clock.tl.upd.bar);
  return (
    <i
      className="ll-stack-seg"
      title={label}
      style={{ width: (w.v * 100).toFixed(2) + '%', background: color }}
    />
  );
}
