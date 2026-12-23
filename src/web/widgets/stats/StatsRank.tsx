import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { Empty, Title } from '@luoli/ui/controls';
import { Tooltip } from '@luoli/ui/overlay';
import { Col, ColHead, ColScroll } from '@luoli/ui/layout';
import { usePrefs } from '../../lib/prefs';
import type { StatsChartKind } from '../../lib/prefs';
import { db } from '../../model/db';
import { showConvOnDesk } from '../../state/actions';
import { ConvName } from '../../components/ConvName';
import { spokenName } from '../../model/conv-kind';
import { ConvIdAvatar } from '../sessions/ConvList';
import type { WidgetHandle } from '../types';
import { AnimNum } from './anim/AnimNum';
import { useAnim, useTw } from './anim/engine';
import type { Clock } from './anim/engine';
import { Tw } from './anim/tween';
import { useFlip } from './anim/flip';
import { fitHide } from './card-parts';
import { abbrCount, unitParts } from './format';
import { emptyText, rankLabel, rankOf } from './range';
import type { RangeKey, RankConv, StatsView } from './range';
import { BEHIND_GAP, RANK_SIZE, capTone, capWidth, nameAt, placeName } from './rank-layout';
import type { RankSize } from './rank-layout';
import { PartsText } from './chart-parts';
import { plainText, threeParts } from './tokens';

/* 会话统计（各会话在选的范围里的排行，跟着图的「回复 / token」换）：全屏的右栏（StatsRank）和桌面卡片里的一块（CardRank）。
   - 按 token 时下面说的「回复数」换成输入加输出的 token，右端写「1.5M」，悬停（焦点）出气泡写三项；胶囊换成藤紫（stats-rank.css）；
   - 行的次序按回复数多的在前；一行是一条胶囊：左端是头像（没有图的是标题的第一个字；命令行会话是 >_），后面是会话的标题，最右是回复数加「次」。
     胶囊的长度和深浅都表示回复数占最多那个的比例，最短是包着头像的一个圆。整行能点：全屏的点了去「会话」的全屏并选中那个会话，卡片的点了在会话卡片里选中那个会话；
   - 胶囊是垫在内容下面的一层底（只有颜色和形状），按胶囊的形状裁出来；字一律浅色。全屏和卡片的行高、头像大小不同，见 rank-layout.ts；
   - 名字放在哪（胶囊里、胶囊后面、跨着胶囊的边）按最终的宽度定，见 rank-layout.ts；
   - 全屏的右栏没有回复时在栏里居中写「今天尚无回复」「近 7 天尚无回复」等（range.ts 的 emptyText）；卡片里没有回复时这一块不出现；
   - 入场：胶囊从圆伸到该有的宽、数滚上去；更新：宽、数从当前值走到新值，颜色过渡，名字换地方时平滑地挪；次序变了，行平滑地挪到新的位置（anim/flip.ts）。样式在 styles/stats-rank.css。 */
/** 「回复 / token」换了的那一次渲染里，原来没有的行直接出现（不从头长） */
function useAppeared(kind: StatsChartKind, rows: readonly RankConv[]) {
  const last = useRef<{ kind: StatsChartKind; ids: Set<string> }>(null);
  const prev = last.current;
  useLayoutEffect(() => {
    last.current = { kind, ids: new Set(rows.map((c) => c.id)) };
  });
  return (id: string) => prev !== null && prev.kind !== kind && !prev.ids.has(id);
}

/** 行右端的数：回复是「12 次」；token 照卡片读数的写法，单位小一号淡一点 */
const tokenText = (text: string) =>
  unitParts(text).map((p, i) =>
    p.unit ? (
      <i className="tr-unit" key={i}>
        {p.text}
      </i>
    ) : (
      p.text
    ),
  );

/** 名字连标识自然的宽：名字被截断时也量得到全长。宁可量大不能量小，少零点几像素就会多出省略号：
    多加的 2 补名字、数字、行宽取整的误差。不用 getBoundingClientRect，全屏形变里它量到的是缩放过的 */
function nameWidth(row: HTMLElement) {
  const name = row.querySelector<HTMLElement>('.tr-name .conv-name')!;
  const text = name.querySelector<HTMLElement>('.conv-name-t')!;
  const tag = name.querySelector<HTMLElement>('.conv-tag');
  const after = tag
    ? parseFloat(getComputedStyle(name).columnGap) + parseFloat(getComputedStyle(tag).width)
    : 0;
  return Math.ceil(text.scrollWidth + after) + 2;
}

/** 行、名字（连同标识）、数字（连同「次」）的宽；量不到（还藏着）时是上一次的值，从没量到过是 0 */
function useRowSize(ref: RefObject<HTMLElement | null>, name: string, num: string) {
  const [size, setSize] = useState({ row: 0, name: 0, num: 0 });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el?.offsetWidth) return;
    /* offsetWidth 不受形变缩放的影响 */
    const next = {
      row: el.offsetWidth,
      name: nameWidth(el),
      num: el.querySelector<HTMLElement>('.tr-num')!.offsetWidth,
    };
    setSize((s) => (s.row === next.row && s.name === next.name && s.num === next.num ? s : next));
  }, [ref]);
  useLayoutEffect(measure, [measure, name, num]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    /* 字体分块加载，加载完名字的宽会变 */
    document.fonts.addEventListener('loadingdone', measure);
    void document.fonts.ready.then(measure);
    return () => {
      ro.disconnect();
      document.fonts.removeEventListener('loadingdone', measure);
    };
  }, [ref, measure]);
  return size;
}

/** 名字左边离行左端多远。排在胶囊后面是胶囊右端加间隔，别的情况固定。
    入场以前都在固定处，入场时照胶囊伸长的进度走到最终的位置；之后换地方、数变了按更新的时间挪；行宽变了直接到位 */
function useNameAt(
  clock: Clock,
  bar: { tw: Tw; v: number; now: number },
  behind: boolean,
  size: RankSize,
  row: number,
  f: number,
) {
  const ref = useRef<Tw>(null);
  ref.current ??= new Tw();
  const tw = ref.current;
  const lastRow = useRef(-1);
  const resized = lastRow.current !== row;
  lastRow.current = row;
  const start = nameAt(size);
  const to = behind ? capWidth(size, row, f) + BEHIND_GAP : start;
  const entering = bar.tw.pre || (bar.tw.from === 0 && bar.now < bar.tw.end());
  let x: number;
  if (entering || resized) {
    x = entering ? start + (to - start) * (bar.v / f) : to;
    tw.jump(clock, x, bar.now);
  } else {
    tw.sync(clock, to, clock.tl.rank.bar, clock.tl.upd.bar, bar.now);
    x = tw.value(bar.now);
  }
  useLayoutEffect(() => {
    clock.keepUntil(tw.end());
  });
  return x;
}

function Row({
  c,
  max,
  full,
  handle,
  range,
  kind,
  appeared,
}: {
  c: RankConv;
  max: number;
  full: boolean;
  range: RangeKey;
  kind: StatsChartKind;
  appeared: boolean;
  handle?: WidgetHandle;
}) {
  const clock = useAnim();
  const { tl } = clock;
  /* 标题先用会话列表里现在的 */
  const name = db.conv(c.id)?.title || c.title || '会话';
  const ref = useRef<HTMLButtonElement>(null);
  const token = kind === 'token';
  const written = token ? abbrCount(c.value) : String(c.value);
  /* 种类取会话列表里的，列表里没有时不出标识 */
  const convKind = db.conv(c.id)?.kind;
  const measured = useRowSize(ref, `${convKind} ${name}`, `${kind} ${written}`);
  const size = full ? RANK_SIZE.full : RANK_SIZE.card;
  const f = c.value / max;
  const [jump] = useState(appeared);
  /* 换过「回复 / token」以后，数不从旧的走（次数和 token 不是一种量），从 0 数上来，快慢同图的切换 */
  const [initial] = useState(kind);
  const switched = useRef(false);
  if (kind !== initial) switched.current = true;
  const bar = useTw(clock, f, tl.rank.bar, tl.upd.bar, false, jump);
  useLayoutEffect(() => {
    clock.keepUntil(bar.tw.end());
  });
  const behind = measured.row > 0 && placeName({ size, ...measured, f }) === 'behind';
  const left = useNameAt(clock, bar, behind, size, measured.row, f);
  const open = full ? '打开会话' : '在会话中打开';
  const parts = token ? threeParts(c.parts) : undefined;
  const label = rankLabel(
    spokenName(name, convKind),
    range,
    written,
    parts && plainText(parts),
    open,
  );
  return (
    <Tooltip content={parts && <PartsText parts={parts} />} disabled={!token} side="left">
      <button
        ref={ref}
        type="button"
        className="tr-row"
        role={full ? undefined : 'listitem'}
        data-flip={c.id}
        data-kind={kind}
        data-new={jump ? '' : undefined}
        style={
          {
            '--tr-h': `${size.h}px`,
            '--tr-av': `${size.avatar}px`,
            '--tr-inset': `${size.inset}px`,
            '--tr-gap': `${size.gap}px`,
          } as CSSProperties
        }
        aria-label={label}
        onClick={() =>
          full ? handle?.openFull('sessions', { convId: c.id }) : showConvOnDesk(c.id)
        }
      >
        <span
          className="tr-cap"
          aria-hidden="true"
          style={
            {
              '--tr-t': `${(capTone(f) * 100).toFixed(2)}%`,
              /* 右边裁掉的是胶囊没伸到的部分 */
              clipPath: `inset(0 calc((100% - ${size.h}px) * ${(1 - bar.v).toFixed(4)}) 0 0 round ${size.h / 2}px)`,
            } as CSSProperties
          }
        ></span>
        <span className="tr-face">
          <ConvIdAvatar convId={c.id} name={name} size={28} />
          <span className="tr-name" style={{ paddingLeft: left - nameAt(size) }}>
            <ConvName title={name} kind={convKind} />
          </span>
          <span className="tr-num">
            <AnimNum
              key={kind}
              value={c.value}
              fmt={token ? abbrCount : undefined}
              render={token ? tokenText : undefined}
              cue={switched.current ? tl.swap(0, 1) : tl.rank.count}
              jump={jump}
              align="end"
            />
            {!token && <i style={bar.tw.pre ? { visibility: 'hidden' } : undefined}>次</i>}
          </span>
        </span>
      </button>
    </Tooltip>
  );
}

/** 全屏的右栏 */
export function StatsRank({
  view,
  range,
  handle,
  empty,
}: {
  view: StatsView;
  range: RangeKey;
  handle: WidgetHandle;
  /** 还没有数据（加载中、读取失败）：栏里什么都不写 */
  empty?: boolean;
}) {
  const clock = useAnim();
  const kind = usePrefs((p) => p.statsChart);
  const rows = empty ? [] : rankOf(view, kind);
  const max = rows[0]?.value ?? 1;
  const appeared = useAppeared(kind, rows);
  const list = useRef<HTMLDivElement>(null);
  useFlip(list, rows.map((c) => c.id).join(','), clock.started);
  return (
    <Col side="right" aria-label="会话统计">
      <ColHead>
        <Title level="sec" count={rows.length ? `${rows.length} 个` : undefined}>
          会话统计
        </Title>
      </ColHead>
      <ColScroll className="tf-rank-scroll" data-flip-base="">
        {rows.length ? (
          <div ref={list} style={{ display: 'contents' }}>
            <div className="tf-rank-list">
              {rows.map((c) => (
                <Row
                  key={c.id}
                  c={c}
                  max={max}
                  full
                  handle={handle}
                  range={range}
                  kind={kind}
                  appeared={appeared(c.id)}
                />
              ))}
            </div>
          </div>
        ) : (
          !empty && <Empty title={emptyText(range, kind)} />
        )}
      </ColScroll>
    </Col>
  );
}

/** 占位的行：看不见、读屏不念，只占一行的高 */
const blankRows = (n: number) =>
  Array.from({ length: n }, (_, i) => (
    <div key={`blank-${i}`} aria-hidden="true" style={{ height: RANK_SIZE.card.h }} />
  ));

/** 卡片里的排行：最多列 max 个，放不下的由 fitHide 从最后一名起整行藏掉（见 card-parts.tsx）。
    图占卡片里剩下的高：「回复」「token」两边的行数不同时（token 还列没有回复、只用过 token 的），少的那边补占位的行，切换时图不变高矮 */
export function CardRank({
  view,
  range,
  pending,
  max = 14,
}: {
  view: StatsView;
  range: RangeKey;
  /** 过去的数还在取 */
  pending: boolean;
  max?: number;
}) {
  const clock = useAnim();
  const kind = usePrefs((p) => p.statsChart);
  const all = rankOf(view, kind);
  const appeared = useAppeared(kind, all);
  const list = useRef<HTMLDivElement>(null);
  /* 换「回复 / token」时只有图和这里重新渲染，卡片本身不渲染：行数变了当场再定一次藏哪些行，不然有一帧是超高的 */
  useLayoutEffect(() => {
    const inner = list.current?.closest<HTMLElement>('.tc-in');
    if (inner) fitHide(inner);
  });
  useFlip(list, all.map((c) => c.id).join(','), clock.started);
  /* 取的时候留出最后的样子（看不见、读屏不念）：收不收紧、图多高都和取到以后一样。行数按会话列表估 */
  if (pending)
    return (
      <section className="tc-rank tc-rank-wait" data-rank="" aria-hidden="true">
        <Title level="sec">会话统计</Title>
        <div className="tc-rank-rows" ref={list}>
          {blankRows(Math.max(1, Math.min(max, db.sorted().length)))}
        </div>
      </section>
    );
  const other = rankOf(view, kind === 'reply' ? 'token' : 'reply').length;
  const rows = Math.min(max, Math.max(all.length, other));
  if (!rows) return null;
  /* 这一边一行都没有：整块连标题看不见，只占位置 */
  const none = !all.length;
  const top = all[0]?.value ?? 1;
  return (
    <section
      className={none ? 'tc-rank tc-rank-wait' : 'tc-rank'}
      data-rank=""
      aria-label="会话统计"
      aria-hidden={none || undefined}
    >
      <Title level="sec" count={`${all.length} 个`}>
        会话统计
      </Title>
      <div className="tc-rank-rows" role="list" ref={list}>
        {all.slice(0, max).map((c) => (
          <Row
            key={c.id}
            c={c}
            max={top}
            full={false}
            range={range}
            kind={kind}
            appeared={appeared(c.id)}
          />
        ))}
        {blankRows(rows - Math.min(all.length, max))}
      </div>
    </section>
  );
}
