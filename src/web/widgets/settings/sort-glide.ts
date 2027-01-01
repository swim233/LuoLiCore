import { Component } from 'react';
import type { ReactNode, RefObject } from 'react';
import { bezierSteps, cssBezier } from '@luoli/ui/easing';
import type { Bezier } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';

/** 各行滑过去多久（毫秒）：键盘换的、松手落下的 */
const KEY_MS = 260;
export const DROP_MS = 240;
const GLIDE: Bezier = [0.3, 0.8, 0.3, 1];

/** 一行画在哪：正中离列表顶多远，文字那一块的上边离正中多远 */
export interface Look {
  mid: number;
  text: number;
}

/**
 * 从 was 滑到 now，开头整行、文字块各往回挪多远。换了第一名，「使用中」换到另一行，两行的高跟着对调：
 * 把手、下拉总在行的正中，整行就按正中算，不按行顶；文字块离正中的远近也变了，另外补上
 */
export function slideFrom(was: Look, now: Look, dpr: number) {
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  const row = snap(was.mid - now.mid);
  return { row, text: snap(was.mid + was.text - now.mid - now.text) - row };
}

const textOf = (row: Element) => row.querySelector<HTMLElement>('.set-row-text')!;
function lookOf(row: HTMLElement) {
  const box = row.getBoundingClientRect();
  const mid = box.top + box.height / 2;
  const mark = row.querySelector<HTMLElement>('.set-mark');
  const at = mark?.getBoundingClientRect();
  return {
    mid: mid - row.parentElement!.getBoundingClientRect().top,
    text: textOf(row).getBoundingClientRect().top - mid,
    height: box.height,
    mark,
    /** 状态字在行里的位置：左边，上边离正中多远 */
    markAt: at && { left: at.left - box.left, top: at.top - mid },
  };
}
type Looks = Map<string, ReturnType<typeof lookOf>>;

interface Props {
  box: RefObject<HTMLDivElement | null>;
  ids: string;
  /** 手里拖着的来源 */
  held: string | undefined;
  children: ReactNode;
}

/**
 * 来源的列表外面的一层。先后变了、松开了手里的一行：各行从眼下画着的位置一次滑到新的位置，行高的变化、「使用中」的淡入淡出都在这一下里。
 * 落点不预先算，换好以后由浏览器排
 */
export class SortGlide extends Component<Props> {
  private running: Animation[] = [];

  override getSnapshotBeforeUpdate(prev: Props): Looks | null {
    const { box, ids, held } = this.props;
    if (!box.current || !motionOn()) return null;
    if (prev.ids === ids && (!prev.held || held)) return null;
    return new Map(rowsOf(box.current).map((row) => [row.dataset.id!, lookOf(row)]));
  }

  override componentDidUpdate(prev: Props, _state: unknown, looks: Looks | null) {
    if (!looks) return;
    for (const a of this.running) a.cancel();
    this.running = [];
    const rows = rowsOf(this.props.box.current!);
    if (rows.length !== looks.size) return;
    const duration = prev.held ? DROP_MS : KEY_MS;
    const easing = cssBezier(GLIDE);
    const go = (el: Element, frames: Keyframe[], more?: KeyframeAnimationOptions) => {
      const a = el.animate(frames, { duration, easing, ...more });
      this.running.push(a);
      return a;
    };
    const shift = (el: Element, from: number, to = 0) =>
      from !== to &&
      go(el, [{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }], {
        easing: bezierSteps(GLIDE, to - from, duration),
      });
    /* 先都量完再动：一边量一边动，每一行都要重新排版 */
    const moves = rows.flatMap((row) => {
      const was = looks.get(row.dataset.id!);
      return was ? [{ row, was, now: lookOf(row) }] : [];
    });
    for (const { row, was, now } of moves) {
      const far = slideFrom(was, now, window.devicePixelRatio || 1);
      shift(row, far.row);
      shift(textOf(row), far.text);
      if (now.mark && !was.mark) go(now.mark, [{ opacity: 0 }, { opacity: 1 }]);
      if (was.mark && was.markAt && !now.mark) {
        const gone = was.mark.cloneNode(true) as HTMLElement;
        gone.ariaHidden = 'true';
        gone.style.cssText = `position:absolute;left:${was.markAt.left}px;top:${now.height / 2 + was.markAt.top}px`;
        row.append(gone);
        shift(gone, 0, -far.text);
        const a = go(gone, [{ opacity: 1 }, { opacity: 0 }], { fill: 'forwards' });
        a.onfinish = a.oncancel = () => gone.remove();
      }
      if (prev.held !== row.dataset.id) continue;
      const grown = (now.height - was.height) / 2;
      const pseudoElement = '::before';
      go(row, [{ inset: `${2 + grown}px 6px` }, { inset: '2px 6px' }], { pseudoElement });
      /* 底等快到位了再淡：还压着别的行就透了，两行的字会叠在一起 */
      go(row, [{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], {
        pseudoElement,
        easing: 'linear',
      });
    }
  }

  override render() {
    return this.props.children;
  }
}

function rowsOf(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLElement>(':scope > .set-src')];
}
