import type { CSSProperties } from 'react';
import { Title } from '@luoli/ui/controls';
import { Num, Whole } from './Num';
import type { Fmt } from './Num';
import { abbrCount, purposeRows } from './format';
import type { TodaySummary } from '../../model/types';
import { Legend } from './parts';

/* 整页的「token 消耗分布」：每种用途一行，名字、一根横条、输入、输出、占比。
   横条分命中缓存、未命中、输出三段，颜色同图，长短和用得最多的那一行比（占满 97%）；有数的一段再少也看得见。读屏用右边的数。 */
const TOKENS: Fmt = (v) => [abbrCount(v)];
const SHARE: Fmt = (v) => [`${v.toFixed(1)}%`];
const KINDS = ['hit', 'miss', 'out'] as const;
/** 用得最多的那一行占满几成；一段至少占几成（百分数） */
const LONGEST = 97;
const SHORTEST = 2;

export function TokenUse({
  by,
  ready,
  enter,
}: {
  by: TodaySummary['tokensByPurpose'];
  ready: boolean;
  enter: boolean;
}) {
  const rows = purposeRows(by);
  const top = Math.max(1, ...rows.map((r) => r.input + r.output));
  return (
    <section className="stats-late" aria-label="token 消耗分布">
      <div className="stats-sec">
        <Title level="sec">token 消耗分布</Title>
        <Legend />
      </div>
      <div className="stats-use" role="table" aria-label="token 消耗分布">
        <div className="stats-use-row" role="row" data-head="">
          <span role="columnheader" />
          <span role="presentation" />
          <span role="columnheader">输入</span>
          <span role="columnheader">输出</span>
          <span role="columnheader">占比</span>
        </div>
        {rows.map((r) => (
          <div className="stats-use-row" role="row" key={r.key}>
            <span role="rowheader">{r.label}</span>
            <span className="stats-use-bar" role="presentation">
              {KINDS.filter((k) => r[k] > 0).map((k) => (
                <i
                  key={k}
                  data-k={k}
                  style={
                    { '--w': `${Math.max(SHORTEST, (r[k] / top) * LONGEST)}%` } as CSSProperties
                  }
                />
              ))}
            </span>
            <span role="cell">
              <Whole value={ready ? r.input : undefined} side="left">
                <Num
                  value={ready ? r.input : undefined}
                  fmt={TOKENS}
                  from={enter ? 0 : undefined}
                />
              </Whole>
            </span>
            <span role="cell">
              <Whole value={ready ? r.output : undefined} side="left">
                <Num
                  value={ready ? r.output : undefined}
                  fmt={TOKENS}
                  from={enter ? 0 : undefined}
                />
              </Whole>
            </span>
            <span role="cell">
              <Num value={ready ? r.share : undefined} fmt={SHARE} from={enter ? 0 : undefined} />
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
