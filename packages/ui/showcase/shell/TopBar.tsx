import { Seg } from '../components/Seg';
import { DEFAULT_ENTRY, HOME } from '../entries';
import type { Entry } from '../entries';
import { ZOOMS, chooseMotion, chooseZoom, useMotionMode, useZoom } from '../lib/prefs';
import type { Zoom } from '../lib/prefs';
import type { MotionMode } from '../../src/motion';

/* 顶栏：标志（点了回首页）、导航、动画开关和缩放。
   「组件」在任何一个组件页上都算当前的；变量、刻度、面是整页的，各算各的；在首页（没有条目）时四项都不是当前的。
   顶栏不跟着缩放走（缩放作用在 .sc-body 上） */
const NAV: readonly (readonly [string, string])[] = [
  [DEFAULT_ENTRY, '组件'],
  ['tokens', '变量'],
  ['scale', '刻度'],
  ['surfaces', '面'],
];

export function TopBar({ entry }: { entry: Entry | undefined }) {
  const zoom = useZoom();
  const mode = useMotionMode();
  const current = (id: string) =>
    entry !== undefined && (id === DEFAULT_ENTRY ? !entry.Whole : entry.id === id);
  return (
    <header className="sp-bar">
      <a className="sp-logo" href={`#${HOME}`}>
        <svg viewBox="-50 -50 100 100" aria-hidden="true">
          <path d="M0-42C3-14 14-3 42 0C14 3 3 14 0 42C-3 14-14 3-42 0C-14-3-3-14 0-42Z" />
        </svg>
        luoli/ui
      </a>
      <nav className="sp-nav" aria-label="主导航">
        {NAV.map(([id, label]) => (
          <a key={id} href={`#${id}`} aria-current={current(id) ? 'page' : undefined}>
            {label}
          </a>
        ))}
      </nav>
      <div className="sp-bar-ctl">
        <div className="sc-bar-group">
          <span className="sc-bar-label">动画</span>
          <Seg<MotionMode>
            label="动画开关"
            value={mode}
            items={[
              ['system', '跟随系统'],
              ['on', '开'],
              ['off', '关'],
            ]}
            onPick={chooseMotion}
          />
        </div>
        <div className="sc-bar-group">
          <span className="sc-bar-label">缩放</span>
          <Seg<Zoom>
            label="缩放"
            value={zoom}
            items={ZOOMS.map((z) => [z, `${Math.round(z * 100)}%`] as const)}
            onPick={chooseZoom}
          />
        </div>
      </div>
    </header>
  );
}
