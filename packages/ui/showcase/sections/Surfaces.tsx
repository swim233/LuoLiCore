import { Stage } from '../components/Stage';
import { useSkyCheck } from '../lib/sky-check';
import { Group } from './controls/shared';

/* 「面」页：三种面（玻璃面板、半透明面板、夜空窗口的底），纯 CSS，没有 React 组件（直接写类名）。
   玻璃要垫在有东西的底上才看得出模糊，所以摆在夜空窗口（带星点）上。 */

const INDEX: readonly (readonly [string, string])[] = [
  ['surf-glass', '玻璃面板'],
  ['surf-inset', '半透明面板'],
  ['surf-sky', '夜空窗口的底'],
];

const SAMPLE = '一块面：圆角、底、边光都由类名给。';

function GlassBlock() {
  return (
    <Group id="surf-glass" title="玻璃面板" sub=".ll-glass">
      <Stage kind="sky">
        <div
          className="sc-pill-row"
          style={{ alignItems: 'flex-start', minHeight: 110 }}
          data-demo="glass"
        >
          <div
            className="ll-glass"
            style={{ width: 240, padding: '12px 16px' }}
            data-demo="glass-default"
          >
            {SAMPLE}
          </div>
          <div
            className="ll-glass"
            data-shape="pill"
            style={{ padding: '8px 18px' }}
            data-demo="glass-pill"
          >
            药丸形
          </div>
        </div>
      </Stage>
    </Group>
  );
}

function InsetBlock() {
  return (
    <Group id="surf-inset" title="半透明面板" sub=".ll-inset">
      <Stage kind="sky">
        <div className="sc-pill-row" style={{ alignItems: 'flex-start' }} data-demo="inset">
          <div
            className="ll-inset"
            style={{ width: 240, padding: '10px 14px' }}
            data-demo="inset-default"
          >
            {SAMPLE}
          </div>
          <div
            className="ll-inset"
            data-size="sm"
            style={{ width: 240, padding: '8px 10px' }}
            data-demo="inset-sm"
          >
            小一号：嵌在别的东西里面。
          </div>
        </div>
      </Stage>
    </Group>
  );
}

function SkyBlock() {
  return (
    <Group id="surf-sky" title="夜空窗口的底" sub=".ll-sky · .ll-sky-vig">
      <Stage kind="page">
        <div className="sc-pill-row" style={{ alignItems: 'flex-start' }} data-demo="sky">
          <div
            className="ll-sky"
            style={{
              position: 'relative',
              width: 280,
              height: 150,
              padding: 16,
              boxSizing: 'border-box',
            }}
            data-demo="sky-window"
          >
            <div style={{ padding: 8 }}>窗口：夜空的底，加四周的暗边。</div>
            <i className="ll-sky-vig" aria-hidden="true" style={{ zIndex: 3 }} />
          </div>
          <div
            className="ll-sky"
            style={{
              position: 'relative',
              width: 280,
              height: 150,
              padding: 16,
              boxSizing: 'border-box',
            }}
            data-demo="sky-novig"
          >
            没有暗边的窗口：只有底和圆角。
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <button
              type="button"
              className="ll-sky sc-m-cap"
              data-shape="pill"
              data-demo="sky-pill"
            >
              <span style={{ fontSize: 13, color: 'var(--ll-fg-2)' }}>胶囊</span>
            </button>
          </div>
        </div>
      </Stage>
    </Group>
  );
}

export function Surfaces() {
  const check = useSkyCheck();
  return (
    <>
      {!check.ok && (
        <div className="sc-alert" role="alert" data-sky-alert="">
          <b>星点贴图的参数两处对不上</b>（tokens.css 的 --ll-sky-bg 里静态写的一份，和 sky-stars.ts
          的 SKY_TILES，按数值比）：
          <ul>
            {check.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="sc-ctl-bar">
        <nav className="sc-ctl-index" aria-label="这一页里的块" data-index="">
          {INDEX.map(([id, name]) => (
            <button
              key={id}
              type="button"
              onClick={() =>
                document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
            >
              {name}
            </button>
          ))}
        </nav>
      </div>
      <GlassBlock />
      <InsetBlock />
      <SkyBlock />
    </>
  );
}
