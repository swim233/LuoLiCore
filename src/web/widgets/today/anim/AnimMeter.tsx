import { useEffect, useRef } from 'react';
import { useAnim, useTw } from './engine';
import type { Cue } from './cues';

/* 数据统计里的横条：宽度不走 CSS 的过渡（库的 Meter 是 0.9 秒的过渡，更新时才有、入场时没有），按引擎逐帧写。样式用库的 .ll-meter。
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
export function AnimMeter({ value, cue, label = '' }: { value: number; cue: Cue; label?: string }) {
  const clock = useAnim();
  const f = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  const w = useTw(clock, f, cue, clock.tl.upd.bar);
  const shine = useShine(w.tw.pre ? 0 : f);
  return (
    <div
      className="ll-meter"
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
