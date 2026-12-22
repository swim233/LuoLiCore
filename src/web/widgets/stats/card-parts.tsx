import { useEffect, useLayoutEffect } from 'react';
import type { RefObject } from 'react';

/* 数据统计桌面卡片的「放不下就藏」（排行在 StatsRank.tsx）。 */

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
  inner.removeAttribute('data-tight');
  const over = () => inner.scrollHeight > inner.clientHeight + 0.5;
  const hideRows = () => {
    for (const e of rows) set(e, false);
    let n = rows.length;
    while (n > 0 && over()) set(rows[--n], true);
    return n;
  };
  let n = hideRows();
  /* 矮卡片一行都放不下：收紧间隔再试一次（data-tight，card-stats.css）；还是放不下就照原样 */
  if (rows.length > 0 && n === 0) {
    inner.setAttribute('data-tight', '');
    n = hideRows();
    if (n === 0) inner.removeAttribute('data-tight');
  }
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
