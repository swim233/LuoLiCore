import { clamp } from '@luoli/ui/util';
import { awayOf, followOf, move, nowOf, rowsOf, squeezeOf } from './ride';
import type { Follow, Lead, RectOf, Ride, Row } from './ride';

/* 正在淡出（收回来时淡入）的那份卡片里，写了 data-ride 的行也跟着飞着的走，跟谁和整页里一样算（ride.ts）。
   行里不飞的（图标、人名、折行的回复）和飞着的字一路保持原来的间距，跟着整张卡片淡，里面的 data-late 不算。不一样的两处：
   - 滚动区跟着看得见的头一行走，下边跟着看得见的最后一行：露着的字不会被卡片原来的边切掉，滚出去的也不会露出来；
   - 写在滚动区外面的（卡片里的 worker），整页里没有对应的行，跟着最后一行走，先淡掉。
   这一份是开头照下来的。途中真卡片里多了一行、往上推了，飞着的字跟着真的走，这里的行补上那一段（slip）。
   滚动区要多露的地方开头就用内边距留够，途中不重新排版 */

/** 副本里的一条：b 是它在副本里停在哪，off 是飞着的离真卡片里那一条多远，slip 是真的比副本里的低多少 */
export interface CardLead extends Lead {
  slip: number;
}
export interface CardRide extends Ride {
  /** 这个元素跟着走 */
  has(el: Element): boolean;
}

/** 副本整个淡完是走到几成 */
export const CARD_GONE = 0.25;
/* 被切掉半行的那道边淡掉多高。下边停着时是齐的，走这么一点就淡到这么高；上边停着时就淡着，再往下让半截：会话名会擦着它过去 */
const EDGE = 24;
const EDGE_BY = 0.04;
/* 只露出这么一点的不算看得见 */
const PEEK = 2;

interface Area {
  clip: HTMLElement;
  rows: Row<CardLead>[];
  /** 看得见的，从上到下 */
  seen: Row<CardLead>[];
  /** 滚动区停着时多高 */
  height: number;
  /** 往下多留多少，和写上去的内外边距 */
  tall: number;
  room: Partial<CSSStyleDeclaration>;
  /** 上边本来就淡着；最后一行只露出半截 */
  over: boolean;
  half: boolean;
}

/** root 是卡片的副本，leads 只要滚动区里的，rectOf 量副本里的元素停着时在哪。只读不写 */
export function rideCard(
  root: HTMLElement,
  leads: readonly CardLead[],
  rectOf: RectOf,
): CardRide | null {
  const areas: Area[] = [];
  for (const [clip, all] of rowsOf(root, leads, rectOf)) {
    if (!clip) continue;
    const rows = all.sort((x, y) => x.b.top - y.b.top);
    const { top, height } = rectOf(clip);
    const end = top + height;
    const seen = rows.filter(({ b }) => b.top + b.height > top + PEEK && b.top < end - PEEK);
    if (!seen.length) continue;
    const spread = (key: 'left' | 'top') => {
      const far = rows.map((r) => awayOf(r)[key]);
      return Math.ceil((Math.max(...far) - Math.min(...far)) * CARD_GONE) + 1;
    };
    const cs = getComputedStyle(clip);
    const more = (now: string, by: number) => `${parseFloat(now) + by}px`;
    const wide = spread('left');
    const tall = spread('top');
    const last = seen.at(-1)!.b;
    areas.push({
      clip,
      rows,
      seen,
      height,
      tall,
      /* 加的内边距都用外边距抵掉，里面的行和外面的排版都不变 */
      room: {
        paddingRight: more(cs.paddingRight, wide),
        marginRight: more(cs.marginRight, -wide),
        paddingBottom: more(cs.paddingBottom, tall),
        marginBottom: more(cs.marginBottom, -tall),
      },
      over: cs.maskImage !== 'none',
      half: last.top + last.height > end + PEEK,
    });
  }
  if (!areas.length) return null;
  const foot = [...root.querySelectorAll<HTMLElement>('[data-ride]')].flatMap((el) => {
    const at = el.closest('[data-fly-clip]') ? null : followOf(rectOf(el), leads);
    return at ? [{ el, at }] : [];
  });
  const slipOf = ({ a, b, k }: Follow<CardLead>, dpr: number) =>
    Math.round((a.slip + (b.slip - a.slip) * k) * dpr) / dpr;
  let roomy = false;
  return {
    draw(p, layer, dpr) {
      if (p >= CARD_GONE) return;
      if (!roomy) {
        roomy = true;
        root.style.overflow = 'visible';
        for (const { clip, room } of areas) Object.assign(clip.style, room);
      }
      for (const { clip, rows, seen, height, tall, over, half } of areas) {
        for (const r of rows) r.now = nowOf(r.at, layer, dpr);
        const x = Math.min(...seen.map((r) => r.now.left));
        const y = seen[0].now.top;
        const edge = height + clamp(seen.at(-1)!.now.top - y, 0, tall);
        const by = clamp(p / EDGE_BY, 0, 1);
        const fade = half ? EDGE * by : 0;
        const dim = over || slipOf(seen[0].at, dpr) < -1;
        const top = dim
          ? `transparent ${(EDGE / 2) * by}px, #000 ${EDGE * (1 + by / 2)}px`
          : '#000';
        move(clip, x, y);
        clip.style.clipPath = `inset(0 0 ${height + tall - edge}px)`;
        const low = fade ? `, #000 ${edge - fade}px, transparent ${edge}px` : '';
        clip.style.maskImage = dim || fade ? `linear-gradient(${top}${low})` : '';
        for (const r of rows) r.now.top += slipOf(r.at, dpr);
        for (const r of rows) {
          move(r.el, r.now.left - x, r.now.top - y);
          r.el.style.clipPath = squeezeOf(r, dpr);
        }
      }
      for (const { el, at } of foot) {
        const { left, top } = nowOf(at, layer, dpr);
        move(el, left, top);
        el.style.opacity = String(clamp(1 - (p * 2) / CARD_GONE, 0, 1));
      }
    },
    /* 副本用完就整个扔掉，只有途中要重新量的时候才用得着：量之前放回停着的样子 */
    clear() {
      roomy = false;
      root.style.overflow = '';
      for (const { clip, rows } of areas) {
        clip.style.padding = clip.style.margin = '';
        clip.style.translate = clip.style.clipPath = clip.style.maskImage = '';
        for (const { el } of rows) el.style.translate = el.style.clipPath = '';
      }
      for (const { el } of foot) el.style.translate = '';
    },
    has: (el) => areas.some(({ rows }) => rows.some((r) => r.el.contains(el))),
  };
}
