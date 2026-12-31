import { lateOf } from './chart-paint';

/* 展开、收起时整页里不飞的东西：跟着离得最近的那个飞的字一起挪，不提前停在终点上等，飞的字就不会从它们上面压过去；到最后三成才淡进来（stats-late）。
   图每画一帧叫一次 step（形变时外壳逐帧画图，见 Chart.tsx 的 onStep）。两头的位置只在开始时量一次，途中只写样式。
   外壳的 data-ride 做的是同一件事，这里用不了：排行的一行里左边的名字、右边的数都在飞，它让整行跟着最宽的那个，数比名字宽时整行就歪到左边去；
   一行里没有飞的（「会话统计」的标题）跟的是上面最近的一行，那是最右边的图例。 */

interface Follower {
  el: HTMLElement;
  dx: number;
  dy: number;
}

const flyIn = (root: Element, name: string) =>
  root.querySelector<HTMLElement>(`[data-fly="${CSS.escape(name)}"]`);

export function createFollow(page: HTMLElement) {
  let group: Follower[] | null = null;
  /** 整页的内容层。外壳让它从低一点的地方升上来，这一帧低多少写在它的 transform 上 */
  let layer: HTMLElement | null = null;

  function measure() {
    group = [];
    const card = document.querySelector<HTMLElement>('[data-card="stats"]');
    layer = page.closest<HTMLElement>('.view-in');
    if (!card || !layer) return;
    const c = card.getBoundingClientRect();
    /* 后面那一层缩着的时候量到的卡片也缩了，换算成停下来的 */
    const small = c.width / card.offsetWidth || 1;
    const v = layer.getBoundingClientRect();
    /* 名字叫 name 的字在卡片里、整页里各离自己的框多远，差多少；照左边或右边算 */
    const gap = (name: string | undefined, side: 'left' | 'right' = 'left') => {
      const to = name && flyIn(page, name);
      /* 外壳把飞着的真身藏起来（opacity: 0）。没藏的是滚到头底下去了，没在飞，不跟 */
      if (!to || to.style.opacity !== '0') return null;
      const a = flyIn(card, name)?.getBoundingClientRect();
      const b = to.getBoundingClientRect();
      if (!a?.width || !b.width) return null;
      return {
        dx: (a[side] - c.left) / small - b[side] + v.left,
        dy: (a.top - c.top) / small - b.top + v.top,
      };
    };
    const add = (el: HTMLElement | null, by: ReturnType<typeof gap>) => {
      if (el && by) group!.push({ el, ...by });
    };
    add(page.querySelector('.stats-top > p'), gap('range-all', 'right'));
    let near = gap('replies-0');
    add(page.querySelector('.stats-sec > .ll-title'), near);
    for (const fig of page.querySelectorAll<HTMLElement>('.stats-fig')) {
      const { id } = fig.dataset;
      near = gap(`${id}-name`) ?? gap(`${id}-0`) ?? near;
      add(fig, near);
    }
    const first = page.querySelector<HTMLElement>('.stats-row [data-fly^="name-"]');
    add(page.querySelector('.stats-two'), gap(first?.dataset.fly) ?? near);
  }

  return function step(k: number) {
    if (k === 1) {
      if (!group) return;
      page.removeAttribute('data-flying');
      page.style.removeProperty('--stats-late');
      for (const { el } of group) el.style.transform = '';
      group = null;
      return;
    }
    if (!group) {
      measure();
      page.setAttribute('data-flying', '');
    }
    const dpr = window.devicePixelRatio || 1;
    const px = (n: number) => Math.round(n * dpr) / dpr;
    page.style.setProperty('--stats-late', lateOf(k).toFixed(3));
    const rise = new DOMMatrixReadOnly(layer?.style.transform).m42;
    for (const { el, dx, dy } of group!)
      el.style.transform = `translate(${px(dx * (1 - k))}px,${px(dy * (1 - k)) - rise}px)`;
  };
}
