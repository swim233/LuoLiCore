import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { Chevron, Empty, RowButton, RowList, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll } from '@luoli/ui/layout';
import { EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { db } from '../../model/db';
import type { TodaySummary } from '../../model/types';
import { showConvOnDesk } from '../../state/actions';
import { ConvIdAvatar } from '../sessions/ConvList';
import type { WidgetHandle } from '../types';
import { AnimMeter } from './anim/AnimMeter';
import { AnimNum } from './anim/AnimNum';
import { useAnim } from './anim/engine';

/* 各会话今天的回复的排行：全屏的右栏（TodayRank）和桌面卡片里的一块（CardRank）。
   - 行的次序按回复数多的在前；一行：头像（22，标题的第一个字；命令行会话是 >_）、会话的标题、回复数、下面一道按比例的细条（最多的是满的）；
     全屏的行尾还有一个箭头。整行能点：全屏的点了去「会话」的全屏并选中那个会话，卡片的点了在会话卡片里选中那个会话；
   - 全屏的右栏没有回复时在栏里居中写「今天尚无回复」；卡片里没有回复时这一块不出现；
   - 入场：细条从 0 伸长（带扫光）、数滚上去；更新：数、细条从当前值走到新值；次序变了，行平滑地挪到新的位置（FLIP：量一下每一行的位置，换了就从旧位置滑过来）。 */
interface RankConv {
  id: string;
  replies: number;
  title?: string;
}

/** 排行里要列的会话：回复数大于 0 的、多的在前 */
const rankOf = (t: TodaySummary): RankConv[] =>
  t.conversations.filter((c) => c.replies > 0).sort((a, b) => b.replies - a.replies);

/** 次序变了，行从旧位置滑到新位置：每次渲染以后量每一行（data-flip 标 id）的 offsetTop，和上一次比，变了的做一段位移动画。只有动画开着、入场开始以后才做 */
function useFlip(ref: RefObject<HTMLElement | null>, order: string, on: boolean) {
  const prev = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const next = new Map<string, number>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-flip]')) {
      if (el.offsetParent === null) continue;
      const id = el.dataset.flip!;
      const top = el.offsetTop;
      next.set(id, top);
      const was = prev.current.get(id);
      if (on && was !== undefined && Math.abs(was - top) > 0.5 && motionOn())
        el.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'translateY(0)' }], {
          duration: 380,
          easing: EASE_OUT_CSS,
        });
    }
    prev.current = next;
  }, [ref, order, on]);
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
  const { tl } = useAnim();
  const name = c.title || db.conv(c.id)?.title || '会话';
  const num = (
    <span className={full ? 'tf-rank-n' : 'tc-rank-n'}>
      <AnimNum value={c.replies} cue={tl.rank.count} align="end" />
    </span>
  );
  return (
    <RowButton
      role={full ? undefined : 'listitem'}
      lines={1}
      className={full ? 'tf-rank' : 'tc-rank-row'}
      data-flip={c.id}
      aria-label={
        full
          ? `${name}，今天 ${c.replies} 次回复，打开会话`
          : `${name}，今天 ${c.replies} 次回复，在会话中打开`
      }
      onClick={() => (full ? handle?.openFull('sessions', { convId: c.id }) : showConvOnDesk(c.id))}
      lead={<ConvIdAvatar convId={c.id} name={name} size={22} />}
      title={name}
      side={
        full ? (
          <>
            {num}
            <Chevron className="tf-go" edge="end" />
          </>
        ) : (
          num
        )
      }
    >
      <AnimMeter
        size="xs"
        className="ll-row-bar"
        value={c.replies / max}
        cue={tl.rank.bar}
        label={name}
      />
    </RowButton>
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
    <Col side="right" aria-label="各会话今天的回复">
      <ColHead>
        <Title level="sec" count={rows.length ? `${rows.length} 个` : undefined}>
          各会话今天的回复
        </Title>
      </ColHead>
      <ColScroll className="tf-rank-scroll" style={{ '--ll-scroll-pt': '0px' } as CSSProperties}>
        {rows.length ? (
          <div ref={list} style={{ display: 'contents' }}>
            <RowList className="tf-rank-list">
              {rows.map((c) => (
                <Row key={c.id} c={c} max={max} full handle={handle} />
              ))}
            </RowList>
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
    <section className="tc-rank" data-rank="" aria-label="各会话今天的回复">
      <Title level="sec" count={`${all.length} 个`}>
        各会话今天的回复
      </Title>
      <div className="tc-rank-rows ll-row-list" role="list" ref={list}>
        {all.slice(0, max).map((c) => (
          <Row key={c.id} c={c} max={top} full={false} />
        ))}
      </div>
    </section>
  );
}
