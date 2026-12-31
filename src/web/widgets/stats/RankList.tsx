import { useEffect, useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { colorOf } from '@luoli/ui/chat';
import { Avatar } from '@luoli/ui/controls';
import { SOFT, softSteps } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { Tooltip } from '@luoli/ui/overlay';
import { nf } from '@luoli/ui/util';
import { KindTag } from '../../components/ConvName';
import { SLOW } from '../../lib/debug';
import { useMedia } from '../../lib/media';
import type { StatsChartKind } from '../../lib/prefs';
import { convNameOf, spokenName } from '../../model/conv-kind';
import { db } from '../../model/db';
import { useBusRev } from '../../model/rev';
import { showConv } from '../../state/actions';
import { Num } from './Num';
import type { Fmt } from './Num';
import { abbrCount } from './format';
import { FADE_MS, onSettle } from './motion';
import { tokenWords } from './parts';
import { rankLabel } from './range';
import type { RankConv, RangeKey } from './range';

/* 会话统计（各会话在选的范围里的排行，跟着图的「回复 / token」换）：一行是一根条加会话的头像、名字、数，条长是它占最多那个的几成。
   卡片只列前两个（窗口矮时一个），整页全列。每一行按名次摆在自己的位置上（styles/stats-rank.css 按 --i 算），名次变了从旧位置滑过去，条和数一起走；掉出去又回来的，从上次的地方、长短和数接着走。
   卡片里有的那几行，头像、名字、数在展开、收起时飞到另一边同一个会话那一行。 */

/** 卡片里列几个，也就是前几行飞。styles/shell.css 的 --low 是同一条界线 */
export const useRankCard = () => (useMedia('(max-height: 810px)') ? 1 : 2);

const REPLIES: Fmt = (v) => [`${nf(v)} 次`];
const TOKENS: Fmt = (v) => [abbrCount(v)];

/** 一行此刻看得见的样子：上边在哪、条多宽、多亮 */
interface Look {
  top: number;
  bar: string;
  seen: number;
}
/** 列过的一行，掉出去以后也记着 */
interface Place {
  el: HTMLElement;
  top: number;
  bar: string;
  runs: Animation[];
  gone?: boolean;
}
const barOf = (el: HTMLElement) => el.querySelector<HTMLElement>('.stats-row-bar')!;
const running = (p: Place) => p.runs.some((a) => a.playState === 'running');

/** 名次、条长变了时接着此刻看得见的样子走；新来的淡入，没了的留在原处淡出。list 里每一行是一个写着 data-id 的 li */
function useSlide(list: { current: HTMLUListElement | null }, key: string, enter: boolean) {
  const places = useRef(new Map<string, Place>());
  useLayoutEffect(
    () =>
      onSettle(() => {
        for (const p of places.current.values()) for (const a of p.runs) a.finish();
      }),
    [],
  );
  useLayoutEffect(() => {
    const ul = list.current!;
    const all = places.current;
    const first = !all.size;
    const rows = [...ul.querySelectorAll<HTMLElement>(':scope > li[data-id]')];
    const ids = new Set(rows.map((el) => el.dataset.id!));
    const fade = (p: Place, from: number, to: number) => {
      const run = p.el.animate([{ opacity: from }, { opacity: to }], {
        duration: FADE_MS,
        easing: 'ease',
      });
      p.runs.push(run);
      return run;
    };
    /* 先把此刻的样子都读完再改 */
    const looks = new Map<string, Look>();
    for (const [id, p] of all) {
      if (p.gone && !running(p)) looks.set(id, { top: p.top, bar: p.bar, seen: 0 });
      else if (!running(p)) looks.set(id, { top: p.top, bar: p.bar, seen: 1 });
      else {
        /* React 拿走的行这时不在页面上，量不到：放回去再量 */
        if (!p.el.isConnected) ul.append(p.el);
        const cs = getComputedStyle(p.el);
        looks.set(id, {
          top: p.top + new DOMMatrixReadOnly(cs.transform).m42,
          bar: getComputedStyle(barOf(p.el)).width,
          seen: Number(cs.opacity),
        });
      }
    }
    for (const el of rows) {
      const id = el.dataset.id!;
      const old = all.get(id);
      const next: Place = { el, top: el.offsetTop, bar: `${el.dataset.bar}%`, runs: [] };
      if (old && !old.gone && old.top === next.top && old.bar === next.bar) continue;
      all.set(id, next);
      if (old) for (const a of old.runs) a.cancel();
      if (old && old.el !== el) old.el.remove();
      if (!motionOn() || (first && !enter)) continue;
      const from = looks.get(id) ?? { top: next.top, bar: '0%', seen: 0 };
      const ms = { duration: SOFT.ms * SLOW };
      if (from.seen < 1) fade(next, from.seen, 1);
      const dy = from.top - next.top;
      if (Math.abs(dy) >= 0.5)
        next.runs.push(
          el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
            ...ms,
            easing: softSteps(dy),
          }),
        );
      if (from.bar !== next.bar)
        next.runs.push(
          barOf(el).animate([{ width: from.bar }, { width: next.bar }], {
            ...ms,
            easing: SOFT.css,
          }),
        );
    }
    /* 没了的那几行 React 已经拿走：放回来淡掉，正挪着的接着挪 */
    for (const [id, p] of all) {
      if (ids.has(id) || p.gone) continue;
      p.gone = true;
      const { el } = p;
      if (!motionOn()) {
        el.remove();
        continue;
      }
      el.inert = true;
      el.removeAttribute('data-id');
      el.setAttribute('aria-hidden', 'true');
      el.style.top = `${p.top}px`;
      ul.append(el);
      const out = fade(p, looks.get(id)!.seen, 0);
      out.onfinish = out.oncancel = () => el.remove();
    }
  }, [list, key, enter]);
}

function Row({
  c,
  i,
  share,
  full,
  range,
  kind,
  from,
  flies,
}: {
  c: RankConv;
  i: number;
  /** 占最多那个的百分之几 */
  share: number;
  full: boolean;
  range: RangeKey;
  kind: StatsChartKind;
  /** 挂上时数从几滚过来 */
  from: number | undefined;
  /** 卡片里也有这一行 */
  flies: boolean;
}) {
  const conv = db.conv(c.id);
  /* 标题先用会话列表里现在的；种类列表里没有时不出标识 */
  const title = conv?.title || c.title || '会话';
  const name = convNameOf(title, conv?.kind);
  const token = kind === 'token';
  const parts = tokenWords(c.parts);
  const num = useRef<HTMLSpanElement>(null);
  return (
    <li
      className="stats-row"
      data-id={c.id}
      data-bar={share}
      style={{ '--i': i, '--w': `${share}%` } as CSSProperties}
    >
      <Tooltip content={parts} disabled={!token} side="left" anchor={full ? num : undefined}>
        <button
          type="button"
          aria-label={rankLabel(
            spokenName(title, conv?.kind),
            range,
            token ? abbrCount(c.value) : String(c.value),
            token ? parts : undefined,
            full ? '打开会话' : '在会话中打开',
          )}
          onClick={() => showConv(c.id)}
        >
          <i
            className="stats-row-bar"
            aria-hidden="true"
            data-fly={flies ? `bar-${c.id}` : undefined}
          />
          <Avatar
            size={full ? 28 : 22}
            name={name}
            src={conv?.avatar}
            mark={conv?.kind === 'cli' ? '>_' : undefined}
            color={colorOf(c.id)}
            aria-hidden="true"
            data-fly={flies ? `face-${c.id}` : undefined}
          />
          <span className="conv-name">
            <span className="conv-name-t">
              <span data-fly={flies ? `name-${c.id}` : undefined}>{name}</span>
            </span>
            <span className="stats-row-tag" data-fly={flies ? `tag-${c.id}` : undefined}>
              <KindTag kind={conv?.kind} title={title} />
            </span>
          </span>
          <span className="stats-row-n" ref={num}>
            <Num
              value={c.value}
              fmt={token ? TOKENS : REPLIES}
              from={from}
              fly={flies ? `count-${c.id}` : undefined}
            />
          </span>
        </button>
      </Tooltip>
    </li>
  );
}

export function RankList({
  rows,
  full,
  range,
  kind,
  enter,
}: {
  rows: readonly RankConv[];
  full: boolean;
  range: RangeKey;
  kind: StatsChartKind;
  enter: boolean;
}) {
  useBusRev(['conv:update', 'conv:add', 'data:reset']);
  const list = useRef<HTMLUListElement>(null);
  const seen = useRef(new Map<string, number>());
  useEffect(() => {
    for (const c of rows) seen.current.set(c.id, c.value);
  });
  const card = useRankCard();
  const top = rows[0]?.value ?? 1;
  const shares = rows.map((c) => +((c.value / top) * 100).toFixed(3));
  useSlide(list, rows.map((c, i) => `${c.id}:${shares[i]}`).join(), enter);
  return (
    <ul
      className="stats-rank"
      data-full={full ? '' : undefined}
      ref={list}
      style={{ '--n': rows.length } as CSSProperties}
    >
      {rows.map((c, i) => (
        <Row
          key={c.id}
          c={c}
          i={i}
          share={shares[i]}
          full={full}
          range={range}
          kind={kind}
          from={seen.current.get(c.id) ?? (enter && !seen.current.size ? 0 : undefined)}
          flies={i < card}
        />
      ))}
    </ul>
  );
}
