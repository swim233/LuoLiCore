import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { Empty, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll } from '@luoli/ui/layout';
import { db } from '../../model/db';
import type { TodaySummary } from '../../model/types';
import { showConvOnDesk } from '../../state/actions';
import { ConvIdAvatar } from '../sessions/ConvList';
import type { WidgetHandle } from '../types';
import { AnimNum } from './anim/AnimNum';
import { useAnim, useTw } from './anim/engine';
import type { Clock } from './anim/engine';
import { Tw } from './anim/tween';
import { useFlip } from './anim/flip';
import { BEHIND_GAP, RANK_SIZE, capTone, capWidth, nameAt, placeName } from './rank-layout';
import type { RankSize } from './rank-layout';

/* 会话统计（各会话今天回复的排行）：全屏的右栏（TodayRank）和桌面卡片里的一块（CardRank）。
   - 行的次序按回复数多的在前；一行是一条胶囊：左端是头像（没有图的是标题的第一个字；命令行会话是 >_），后面是会话的标题，最右是回复数加「次」。
     胶囊的长度和深浅都表示回复数占最多那个的比例，最短是包着头像的一个圆。整行能点：全屏的点了去「会话」的全屏并选中那个会话，卡片的点了在会话卡片里选中那个会话；
   - 胶囊是垫在内容下面的一层底（只有颜色和形状），按胶囊的形状裁出来；字一律浅色。全屏和卡片的行高、头像大小不同，见 rank-layout.ts；
   - 名字放在哪（胶囊里、胶囊后面、跨着胶囊的边）按最终的宽度定，见 rank-layout.ts；
   - 全屏的右栏没有回复时在栏里居中写「今天尚无回复」；卡片里没有回复时这一块不出现；
   - 入场：胶囊从圆伸到该有的宽、数滚上去；更新：宽、数从当前值走到新值，颜色过渡，名字换地方时平滑地挪；次序变了，行平滑地挪到新的位置（anim/flip.ts）。样式在 styles/today-rank.css。 */
interface RankConv {
  id: string;
  replies: number;
  title?: string;
}

/** 排行里要列的会话：回复数大于 0 的、多的在前 */
const rankOf = (t: TodaySummary): RankConv[] =>
  t.conversations.filter((c) => c.replies > 0).sort((a, b) => b.replies - a.replies);

/** 行、名字、数字（连同「次」）的宽；量不到（还藏着）时是上一次的值，从没量到过是 0 */
function useRowSize(ref: RefObject<HTMLElement | null>, name: string, replies: number) {
  const [size, setSize] = useState({ row: 0, name: 0, num: 0 });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el?.offsetWidth) return;
    /* offsetWidth 不受形变缩放的影响 */
    const next = {
      row: el.offsetWidth,
      name: el.querySelector<HTMLElement>('.tr-name > span')!.offsetWidth,
      num: el.querySelector<HTMLElement>('.tr-num')!.offsetWidth,
    };
    setSize((s) => (s.row === next.row && s.name === next.name && s.num === next.num ? s : next));
  }, [ref]);
  useLayoutEffect(measure, [measure, name, replies]);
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
}: {
  c: RankConv;
  max: number;
  full: boolean;
  handle?: WidgetHandle;
}) {
  const clock = useAnim();
  const { tl } = clock;
  const name = c.title || db.conv(c.id)?.title || '会话';
  const ref = useRef<HTMLButtonElement>(null);
  const measured = useRowSize(ref, name, c.replies);
  const size = full ? RANK_SIZE.full : RANK_SIZE.card;
  const f = c.replies / max;
  const bar = useTw(clock, f, tl.rank.bar, tl.upd.bar);
  useLayoutEffect(() => {
    clock.keepUntil(bar.tw.end());
  });
  const behind = measured.row > 0 && placeName({ size, ...measured, f }) === 'behind';
  const left = useNameAt(clock, bar, behind, size, measured.row, f);
  return (
    <button
      ref={ref}
      type="button"
      className="tr-row"
      role={full ? undefined : 'listitem'}
      data-flip={c.id}
      style={
        {
          '--tr-h': `${size.h}px`,
          '--tr-av': `${size.avatar}px`,
          '--tr-inset': `${size.inset}px`,
          '--tr-gap': `${size.gap}px`,
        } as CSSProperties
      }
      aria-label={
        full
          ? `${name}，今天 ${c.replies} 次回复，打开会话`
          : `${name}，今天 ${c.replies} 次回复，在会话中打开`
      }
      onClick={() => (full ? handle?.openFull('sessions', { convId: c.id }) : showConvOnDesk(c.id))}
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
      />
      <span className="tr-face">
        <ConvIdAvatar convId={c.id} name={name} size={28} />
        <span className="tr-name" style={{ paddingLeft: left - nameAt(size) }}>
          <span>{name}</span>
        </span>
        <span className="tr-num">
          <AnimNum value={c.replies} cue={tl.rank.count} align="end" />
          <i style={bar.tw.pre ? { visibility: 'hidden' } : undefined}>次</i>
        </span>
      </span>
    </button>
  );
}

/** 全屏的右栏 */
export function TodayRank({
  info,
  handle,
  empty,
}: {
  info: TodaySummary;
  handle: WidgetHandle;
  /** 还没有数据（加载中、读取失败）：栏里什么都不写 */
  empty?: boolean;
}) {
  const clock = useAnim();
  const rows = empty ? [] : rankOf(info);
  const max = rows[0]?.replies ?? 1;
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
                <Row key={c.id} c={c} max={max} full handle={handle} />
              ))}
            </div>
          </div>
        ) : (
          !empty && <Empty title="今天尚无回复" />
        )}
      </ColScroll>
    </Col>
  );
}

/** 卡片里的排行：最多列 max 个，放不下的由 fitHide 从最后一名起整行藏掉（见 card-parts.tsx） */
export function CardRank({ t, max = 14 }: { t: TodaySummary; max?: number }) {
  const clock = useAnim();
  const all = rankOf(t);
  const list = useRef<HTMLDivElement>(null);
  useFlip(list, all.map((c) => c.id).join(','), clock.started);
  if (!all.length) return null;
  const top = all[0].replies;
  return (
    <section className="tc-rank" data-rank="" aria-label="会话统计">
      <Title level="sec" count={`${all.length} 个`}>
        会话统计
      </Title>
      <div className="tc-rank-rows" role="list" ref={list}>
        {all.slice(0, max).map((c) => (
          <Row key={c.id} c={c} max={top} full={false} />
        ))}
      </div>
    </section>
  );
}
