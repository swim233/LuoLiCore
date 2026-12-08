import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { motionOn } from '@luoli/ui/motion';
import { burstAnimates, TIER_HUE, tierOf } from '../model/now-rules';
import type { FxMark, Tier } from '../model/now-rules';
import { status, useStatus } from '../model/status';
import { Badge } from './Badge';
import { useFx } from './Swap';
import type { Fx } from './Swap';

/* 状态徽记加「档换了」的那一圈星尘：顶栏的状态钮和「此刻」的小窗里用。
   档（平静、金、红，见 model/now-rules.ts）换了时徽记外面散出一圈：8 颗，从 ring 大小的 0.12 倍处散到 0.72 倍处，缩到 0.3 倍，淡掉，
   颜色是新那一档的部件色；同一档里换状态不散，刚挂上、按现场补发的、关动画时也不散（burstAnimates）。样式在 styles/now-pop.css（.tb）。
   每换一次重新挂一份，样式里的动画跑一遍（0.75 秒），走完（这里留到 0.8 秒）就把这一份拿掉。 */
const BURST_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315];
const BURST_MS = 800;
/** 返回 0 表示没有在放，别的是这一次的编号（当 key 用） */
function useBurst(tier: Tier, fx: Fx<FxMark>) {
  const [n, setN] = useState(0);
  const seq = useRef(0);
  useLayoutEffect(() => {
    if (burstAnimates(fx.prev, fx.cur, motionOn())) setN(++seq.current);
  }, [tier]);
  useEffect(() => {
    if (n === 0) return;
    const t = setTimeout(() => setN(0), BURST_MS);
    return () => clearTimeout(t);
  }, [n]);
  return n;
}

/** size：徽记的大小；ring：星尘那一圈的直径（不写就是徽记的大小；徽记很小时要写大一点，免得圈太小） */
export function TierBadge({ size, ring = size }: { size: number; ring?: number }) {
  const snap = useStatus();
  const fx = useFx(() => status.fxMark());
  const tier = tierOf(snap.state);
  const burst = useBurst(tier, fx);
  return (
    <span className="tb">
      <Badge size={size} />
      {burst > 0 && (
        <span
          key={burst}
          className="tb-bu"
          style={{ '--bu': TIER_HUE[tier], '--s': ring + 'px' } as CSSProperties}
          aria-hidden="true"
        >
          {BURST_ANGLES.map((a) => (
            <i key={a} style={{ '--a': a + 'deg' } as CSSProperties} />
          ))}
        </span>
      )}
    </span>
  );
}
