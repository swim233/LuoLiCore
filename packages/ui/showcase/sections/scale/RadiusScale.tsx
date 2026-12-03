import type { ReactNode } from 'react';
import { Compare } from '../../components/Compare';
import { CopyName } from '../../components/CopyName';
import { ProposalCells } from '../../components/Proposal';
import { Stage } from '../../components/Stage';
import { RADIUS_OTHER, RADIUS_STATS, RADIUS_WINDOW } from '../../data/scale-stats';
import { cssVar } from '../../lib/css-read';
import { nearestTier, parsePx, radiusTiers } from '../../lib/tiers';
import type { Tier } from '../../lib/tiers';
import { MenuSample, SegSample, SmallSample, TraySample } from './samples';

/* 圆角：每档一个方块，专用值单独一排，一张对照表，几个对比块 */

/* 对比块：面板里真实用到这个值的东西（照面板现在的样子画，样例在 samples.tsx）。[现在的 px, 画什么, 在哪用到] */
const PAIRS: {
  px: number;
  what: string;
  where: string;
  render: (r: string, tiers: readonly Tier[]) => ReactNode;
}[] = [
  {
    px: 14,
    what: '会话菜单',
    where: '对话里选会话的菜单、弹出框、今日概况的数字格',
    render: (r) => <MenuSample radius={r} />,
  },
  {
    px: 18,
    what: '收纳盒',
    where: '整理时从底部滑上来的收纳盒',
    render: (r) => <TraySample radius={r} />,
  },
  {
    px: 9,
    what: '分段选择',
    where: '分段选择（外框 9px、选中的按钮 7px，一起并）、窗口标题栏的按钮、菜单项',
    render: (r, tiers) => <SegSample outer={r} inner={innerOf(r, tiers)} />,
  },
  {
    px: 3,
    what: '能量槽和焦点环',
    where: '今日概况的能量槽、链接和折叠上的键盘焦点环',
    render: (r) => <SmallSample radius={r} />,
  },
];
/** 分段选择里的按钮 7px：并的时候用「7 的最近一档」。现在的写法传 7px，并过去的写法传那一档的 var() */
function innerOf(outer: string, tiers: readonly Tier[]) {
  return outer.startsWith('var(') ? `var(${nearestTier(7, tiers).name})` : '7px';
}

const px = (v: number | null) => (v == null ? '' : `${v}px`);

export function RadiusScale() {
  const tiers = radiusTiers();
  const litPx = parsePx(cssVar('--ll-radius-lit'));
  const sum = RADIUS_STATS.reduce((n, s) => n + s.decl, 0);
  const sumBubble = RADIUS_STATS.reduce((n, s) => n + s.bubble, 0);
  return (
    <section className="sc-group" id="scale-radius" data-group="scale-radius">
      <h3 className="sc-h3">
        圆角 <span className="sc-count">{tiers.length} 档</span>
      </h3>
      <div className="sc-tiers is-squares">
        {tiers.map((t) => (
          <div className="sc-tier" key={t.name} data-tier={t.name}>
            <div className="sc-square" style={{ borderRadius: `var(${t.name})` }} />
            <div className="sc-tier-name">
              <CopyName name={t.name} />
              <span className="sc-px">{t.px}px</span>
            </div>
          </div>
        ))}
      </div>

      <h4 className="sc-h4">专用值</h4>
      <div className="sc-tiers is-squares is-special">
        <div className="sc-tier" data-tier="--ll-radius-window">
          <Stage kind="page" className="sc-square-stage">
            <div className="sc-square is-sky" style={{ borderRadius: 'var(--ll-radius-window)' }} />
          </Stage>
          <div className="sc-tier-name">
            <CopyName name="--ll-radius-window" />
            <span className="sc-px">22px</span>
          </div>
          <span className="sc-tag is-ded">专用，不并</span>
        </div>
        <div className="sc-tier" data-tier="--ll-radius-lit">
          <Stage kind="page" className="sc-square-stage">
            <div className="sc-square" style={{ borderRadius: 'var(--ll-radius-lit)' }} />
          </Stage>
          <div className="sc-tier-name">
            <CopyName name="--ll-radius-lit" />
            <span className="sc-px">{px(litPx)}</span>
          </div>
          <span className="sc-tag is-ded">专用，不并</span>
        </div>
        <div className="sc-tier" data-tier="--ll-bubble-radius">
          <Stage kind="lit" className="sc-square-stage">
            <div
              className="sc-square is-bubble"
              style={{
                borderRadius:
                  'var(--ll-bubble-radius) var(--ll-bubble-radius) var(--ll-bubble-radius) var(--ll-bubble-radius-tail)',
              }}
            />
          </Stage>
          <div className="sc-tier-name">
            <CopyName name="--ll-bubble-radius" />
            <span className="sc-px">16px</span>
          </div>
          <div className="sc-tier-name">
            <CopyName name="--ll-bubble-radius-tail" />
            <span className="sc-px">5px</span>
          </div>
          <span className="sc-tag is-ded">专用，不并</span>
        </div>
      </div>

      <h4 className="sc-h4">现在的圆角并到哪一档</h4>
      <div className="sc-scroll">
        <table className="sc-table" data-table="radius">
          <thead>
            <tr>
              <th>现在的圆角</th>
              <th className="sc-num">条数</th>
              <th className="sc-num">气泡里的（专用）</th>
              <th>并到</th>
              <th className="sc-num">差</th>
            </tr>
          </thead>
          <tbody>
            {RADIUS_STATS.map((s) => (
              <tr key={s.px} data-row={s.px} data-decl={s.decl} data-bubble={s.bubble}>
                <td className="sc-mono">{s.px}px</td>
                <td className="sc-mono sc-num">{s.decl || '—'}</td>
                <td className="sc-mono sc-num">{s.bubble || '—'}</td>
                <ProposalCells value={s.px} tiers={tiers} />
              </tr>
            ))}
            <tr data-row="window" data-decl={RADIUS_WINDOW.decl}>
              <td className="sc-mono">22px</td>
              <td className="sc-mono sc-num">{RADIUS_WINDOW.decl}</td>
              <td className="sc-mono sc-num">—</td>
              <td colSpan={2}>
                <code className="sc-merge">--ll-radius-window</code>{' '}
                <span className="sc-tag is-ded">专用，不并</span>
                <span className="sc-dim"> 被引用 {RADIUS_WINDOW.refs} 处</span>
              </td>
            </tr>
            {RADIUS_OTHER.map((o) => (
              <tr key={o.value} data-row={o.value} data-decl={o.count}>
                <td className="sc-mono">{o.value}</td>
                <td className="sc-mono sc-num">{o.count}</td>
                <td className="sc-mono sc-num">—</td>
                <td colSpan={2} className="sc-dim">
                  {o.note}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>合计</td>
              <td className="sc-mono sc-num" data-total-decl="">
                {sum}
              </td>
              <td className="sc-mono sc-num" data-total-bubble="">
                {sumBubble}
              </td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>

      <h4 className="sc-h4">不在档上的值</h4>
      <div className="sc-cmps">
        {PAIRS.map(({ px, what, where, render }) => {
          const t = nearestTier(px, tiers);
          const n = RADIUS_STATS.find((s) => s.px === px)?.decl ?? 0;
          const extra = px === 9 ? `（里面的按钮 7px → ${nearestTier(7, tiers).px}px）` : '';
          return (
            <Compare
              key={px}
              title={`${what} ${px}px → ${t.px}px${extra}`}
              nowLabel={`现在 ${px}px（${n} 处）`}
              mergedLabel={`并到 ${t.name} · ${t.px}px`}
              now={render(`${px}px`, tiers)}
              merged={render(`var(${t.name})`, tiers)}
              note={where}
            />
          );
        })}
      </div>
    </section>
  );
}
