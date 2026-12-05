import { useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Button, Switch } from '../../src/controls';
import { LitLayers, litFlash } from '../../src/lit';
import { Stage } from '../components/Stage';
import { LIT_PRESETS, LIT_SAMPLES } from '../data/lit-samples';
import type { LitSample } from '../data/lit-samples';
import { litDemoState } from '../lib/lit-demo';
import { useSkyCheck } from '../lib/sky-check';
import { Group } from './controls/shared';

/* 「面」页：四种面（玻璃面板、半透明面板、夜空窗口的底、光面），主要是 CSS：前三种直接写类名；光面是类名加两层（库的 LitLayers）。
   玻璃要垫在有东西的底上才看得出模糊，所以摆在光面上（面板里玻璃面板、半透明面板也都落在光面窗口里）；光面自己有底，摆在页面底上。 */

const INDEX: readonly (readonly [string, string])[] = [
  ['surf-glass', '玻璃面板'],
  ['surf-inset', '半透明面板'],
  ['surf-sky', '夜空窗口的底'],
  ['surf-lit', '光面'],
];

const SAMPLE = '一块面：圆角、底、边光都由类名给。';

function GlassBlock() {
  return (
    <Group id="surf-glass" title="玻璃面板" sub=".ll-glass">
      <Stage kind="lit">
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
      <Stage kind="lit">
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

/* ---------- 光面 ----------
   都是真的 .ll-lit 加 <LitLayers /> 加 .ll-lit-line，大小接近面板里的 1×1 卡片。光的颜色、圆心、挪动的时长写在卡片上（--ll-lit-hue 等）。
   抖动的贴图由 main.tsx 启动时画好（startLitGrain）；动画开关关着时光不挪、入场和亮一下直接到位由库的 still.css 管，
   换色的过渡是这里自己写的（showcase.css 的 .sc-lit-live），关着时也直接换。 */
const css = (o: Record<string, string>) => o as CSSProperties;

function LitDot() {
  return <i className="sc-lit-dot" aria-hidden="true" />;
}

function LitSampleCard({ s }: { s: LitSample }) {
  return (
    <div
      className="ll-lit sc-lit-card"
      style={css({
        '--ll-lit-hue': s.hue,
        '--ll-lit-x': s.x,
        '--ll-lit-y': s.y,
        '--ll-lit-period': s.period,
        '--ll-lit-delay': s.delay,
      })}
      data-demo={`lit-${s.id}`}
    >
      <LitLayers />
      <div className="sc-lit-head">
        <LitDot />
        <span>{s.name}</span>
      </div>
      <code className="sc-lit-sub">
        圆心 {s.x} {s.y}
      </code>
      <i className="ll-lit-line" aria-hidden="true" />
    </div>
  );
}

function LitPlay() {
  const card = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [dim, setDim] = useState(false);
  const [hue, setHue] = useState(LIT_PRESETS[0].hue);
  const st = litDemoState({ hover, dim, hue });
  return (
    <div className="sc-lit-play" data-demo="lit-play">
      <div
        ref={card}
        className="ll-lit sc-lit-card sc-lit-live"
        style={css({
          '--ll-lit-hue': st.hue,
          '--ll-lit-x': '4%',
          '--ll-lit-y': '104%',
          '--ll-lit-period': '11s',
        })}
        data-lit-in={st.entered ? '' : undefined}
        data-lit-dim={dim ? '' : undefined}
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        data-demo="lit-live"
      >
        <LitLayers />
        <div className="sc-lit-head">
          <LitDot />
          <span>光面</span>
        </div>
        <code className="sc-lit-sub" data-lit-state="">
          {st.label}
        </code>
        <i className="ll-lit-line" aria-hidden="true" />
      </div>
      <div className="sc-lit-ctl">
        <div className="sc-lit-ctl-row">
          <span className="sc-lit-ctl-label">入场</span>
          <span className="sc-dim">悬停</span>
        </div>
        <div className="sc-lit-ctl-row">
          <Button size="sm" onClick={() => litFlash(card.current)} data-demo="lit-flash">
            亮一下
          </Button>
        </div>
        <div className="sc-lit-ctl-row">
          <Switch checked={dim} onChange={setDim} label="暗着" data-demo="lit-dim" />
        </div>
        <div className="sc-lit-ctl-row">
          <span className="sc-lit-ctl-label">颜色</span>
          <div className="sc-lit-sws" role="group" aria-label="颜色">
            {LIT_PRESETS.map((p) => (
              <button
                key={p.hue}
                type="button"
                className="sc-lit-sw"
                style={css({ '--sw': p.hue })}
                aria-label={p.name}
                title={p.name}
                aria-pressed={p.hue === hue}
                onClick={() => setHue(p.hue)}
                data-swatch={p.name}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function LitPill() {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      className="ll-lit sc-m-cap sc-lit-pill"
      data-shape="pill"
      data-lit-still=""
      data-lit-in={hover ? '' : undefined}
      style={css({ '--ll-lit-hue': LIT_SAMPLES[0].hue })}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      data-demo="lit-pill"
    >
      <LitLayers />
      <LitDot />
      <span className="sc-lit-pill-name">胶囊</span>
      <i className="ll-lit-line" aria-hidden="true" />
    </button>
  );
}

function LitBlock() {
  return (
    <Group id="surf-lit" title="光面" sub=".ll-lit · .ll-lit-line">
      <Stage kind="page">
        <div className="sc-stage-tag">六种颜色</div>
        <div className="sc-lit-row" data-demo="lit-six">
          {LIT_SAMPLES.map((s) => (
            <LitSampleCard key={s.id} s={s} />
          ))}
        </div>
      </Stage>
      <Stage kind="page">
        <div className="sc-stage-tag">入场、亮一下、暗着、换色</div>
        <LitPlay />
      </Stage>
      <Stage kind="page">
        <div className="sc-stage-tag">胶囊</div>
        <div className="sc-lit-row">
          <LitPill />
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
      <LitBlock />
    </>
  );
}
