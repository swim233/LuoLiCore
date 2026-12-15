import { useEffect, useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { Meter, Roll, RowButton, Title } from '@luoli/ui/controls';
import { db } from '../../model/db';
import type { TodaySummary } from '../../model/types';
import { showConvOnDesk } from '../../state/actions';
import { ConvIdAvatar } from '../sessions/ConvList';

/* 今日概况桌面卡片的两样：排行和「放不下就藏」。 */

/** 各会话今天的回复，多的在前：每行头像（22）、标题、回复数、一道按比例的细条（最多的是满的）；整行能点，点了在会话卡片里选中那个会话。
    今天没有回复时没有这一块。最多列 max 个（高的卡片里多出来的地方多放几行），放不下的由 fitHide 从最后一名起整行藏掉 */
export function CardRank({ t, max = 14 }: { t: TodaySummary; max?: number }) {
  const all = t.conversations.filter((c) => c.replies > 0).sort((a, b) => b.replies - a.replies);
  if (!all.length) return null;
  const top = all[0].replies;
  return (
    <section className="tc-rank" data-rank="" aria-label="各会话今天的回复">
      <Title level="sec" count={`${all.length} 个`}>
        各会话今天的回复
      </Title>
      <div className="tc-rank-rows ll-row-list" role="list">
        {all.slice(0, max).map((c) => {
          const name = c.title || db.conv(c.id)?.title || '会话';
          return (
            <RowButton
              key={c.id}
              role="listitem"
              lines={1}
              className="tc-rank-row"
              aria-label={`${name}，今天 ${c.replies} 次回复，在会话中打开`}
              onClick={() => showConvOnDesk(c.id)}
              lead={<ConvIdAvatar convId={c.id} name={name} size={22} />}
              title={name}
              side={
                <span className="tc-rank-n">
                  <Roll value={c.replies} />
                </span>
              }
            >
              <Meter size="xs" className="ll-row-bar" value={c.replies / top} label={name} />
            </RowButton>
          );
        })}
      </div>
    </section>
  );
}

/* 放不下的整块、整行藏掉，不出滚动条、不留半截：inner 是有定高的竖排（卡片的内容），里面东西的自然高度加起来超过它就算放不下。
   先从排行的最后一名起一行一行藏，排行的行都藏掉了就连标题一起藏；还不够的，再按 data-fit="1"、"2"… 的次序藏（用的地方标）。 */
export function fitHide(inner: HTMLElement) {
  const block = inner.querySelector<HTMLElement>('[data-rank]');
  const rows = block ? [...block.querySelectorAll<HTMLElement>('.tc-rank-rows > *')] : [];
  const extra = [...inner.querySelectorAll<HTMLElement>('[data-fit]')].sort(
    (a, b) => Number(a.dataset.fit) - Number(b.dataset.fit),
  );
  const set = (e: HTMLElement, clipped: boolean) =>
    clipped ? e.setAttribute('data-clip', '') : e.removeAttribute('data-clip');
  for (const e of [...rows, ...(block ? [block] : []), ...extra]) set(e, false);
  const over = () => inner.scrollHeight > inner.clientHeight + 0.5;
  let n = rows.length;
  while (n > 0 && over()) set(rows[--n], true);
  if (block && rows.length > 0 && n === 0) set(block, true);
  for (const e of extra) if (over()) set(e, true);
}

/** 挂上 fitHide：每次渲染以后、容器的大小变了以后各量一次 */
export function useFitHide(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    if (ref.current) fitHide(ref.current);
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => fitHide(el));
    ro.observe(el);
    /* 字体加载完以前量的行高不准 */
    let alive = true;
    void document.fonts?.ready.then(() => alive && fitHide(el));
    return () => {
      alive = false;
      ro.disconnect();
    };
  }, [ref]);
}
