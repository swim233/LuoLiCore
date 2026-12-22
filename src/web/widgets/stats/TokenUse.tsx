import { useMemo } from 'react';
import { AnimNum } from './anim/AnimNum';
import { useAnim, useTws } from './anim/engine';
import { TokenKeys } from './chart-parts';
import { purposeRows } from './format';
import { barLayout } from './tokens';
import { TokenNum } from './units';
import { Title } from '@luoli/ui/controls';
import type { TodaySummary } from '../../model/types';

/* 全屏「数据统计」的「token 消耗分布」：每种用途一行，名字、一根横条、输入和输出的数、占比。
   横条的长短是这种用途占全部（输入加输出）的比例，分命中缓存、未命中、输出三段，颜色同图；读屏用右边的数。
   输入、输出写缩写，悬停出完整的数。
   入场时横条从 0 伸长，新数据来了从旧的长短走到新的。 */
const pct1 = (v: number) => v.toFixed(1) + '%';
const KINDS = ['hit', 'miss', 'out'] as const;

type Row = ReturnType<typeof purposeRows>[number];

function UseRow({ row, all }: { row: Row; all: number }) {
  const clock = useAnim();
  const { tl } = clock;
  /* 三段各占全部的比例 */
  const targets = KINDS.map((k) => (all > 0 ? row[k] / all : 0));
  const { vs } = useTws(clock, targets, () => tl.use.seg, tl.upd.bar);
  const { vs: shown } = useTws(
    clock,
    targets.map((v) => (v > 0 ? 1 : 0)),
    () => tl.use.seg,
    tl.upd.bar,
  );
  const width = vs.reduce((a, b) => a + b, 0);
  const bar = barLayout(shown);
  return (
    <div className="tf-use-row">
      <span className="tf-use-name">{row.label}</span>
      <span className="tf-use-track" aria-hidden="true">
        {width > 0 && (
          <span
            className="tf-use-bar"
            style={{ width: (width * 100).toFixed(2) + '%', minWidth: bar.min }}
          >
            {KINDS.map(
              (k, i) =>
                shown[i] > 0 && (
                  <i
                    key={k}
                    data-k={k}
                    style={{
                      flex: `${vs[i] / width} 1 ${bar.segs[i].basis}px`,
                      marginLeft: bar.segs[i].gap,
                    }}
                  />
                ),
            )}
          </span>
        )}
      </span>
      <span className="tf-use-nums">
        <span className="tf-use-label">输入</span>{' '}
        <TokenNum value={row.input} cue={tl.use.count} slot align="end" className="tf-use-n" />{' '}
        <span className="tf-use-label">输出</span>{' '}
        <TokenNum value={row.output} cue={tl.use.count} slot align="end" className="tf-use-n" />
      </span>
      <span className="tf-use-pct">
        <AnimNum value={row.share} fmt={pct1} cue={tl.use.count} align="end" />
      </span>
    </div>
  );
}

export function TokenUse({ by }: { by: TodaySummary['tokensByPurpose'] }) {
  const rows = useMemo(() => purposeRows(by), [by]);
  const all = rows.reduce((a, r) => a + r.input + r.output, 0);
  return (
    <section className="tf-block" aria-label="token 消耗分布">
      <div className="tk-head" data-surface="full">
        <Title level="sec">token 消耗分布</Title>
        <TokenKeys />
      </div>
      <div className="ll-inset tf-use">
        {rows.map((r) => (
          <UseRow key={r.key} row={r} all={all} />
        ))}
      </div>
    </section>
  );
}
