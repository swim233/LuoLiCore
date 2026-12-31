import { motionOn } from '../motion';
import { toLocalPx, zoomOf } from '../zoom';

/* 「替换 · 清除」这样的一对（ConfirmButton 的 armedPrefix）：点「清除」，前面的「替换」先淡掉，「清除」再往左长出「再点一次」，盖在它的位置上；
   变回去反过来。两段字不同时出现，半路反过来从眼下的深浅接着走。
   钮长多少，左边的外边距就往回收多少：右沿和原来的字都不动，也不推开谁。 */

const FADE_MS = 100;
/** 让开以后这么久（毫秒）没有点在刚才那一块上，前面那颗才能点：在「再点一次」上连着点的，后面几下会落在它身上 */
const REST_MS = 300;

export interface Cover {
  /** 盖上、让开 */
  show(on: boolean): void;
  /** 钮要拿掉了：前面那颗淡回来 */
  end(): void;
}

export function coverPrev(btn: HTMLElement, more: HTMLElement): Cover {
  let prev: HTMLElement | null = null;
  let grown = false;
  let fading: Animation | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /* 刚才盖着的那一块 */
  let area: DOMRect | undefined;

  /* 任何时候只有一样在淡，反过来的时候淡的也还是它 */
  function fade(el: HTMLElement | null, to: 0 | 1, then?: () => void) {
    const from = el ? Number(getComputedStyle(el).opacity) : to;
    fading?.cancel();
    if (el) el.style.opacity = to ? '' : '0';
    if (!el || from === to || !motionOn()) return then?.();
    fading = el.animate([{ opacity: from }, { opacity: to }], FADE_MS * Math.abs(to - from));
    if (then) fading.onfinish = then;
  }
  const width = () => toLocalPx(btn.getBoundingClientRect().width, zoomOf(btn));
  function grow() {
    grown = true;
    const was = width();
    more.style.opacity = '0';
    more.hidden = false;
    btn.style.marginLeft = `${parseFloat(getComputedStyle(btn).marginLeft) + was - width()}px`;
    fade(more, 1);
  }
  function shrink() {
    grown = false;
    area = btn.getBoundingClientRect();
    more.hidden = true;
    btn.style.marginLeft = '';
  }
  function rest() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stopRest();
      if (prev) prev.inert = false;
      prev = null;
    }, REST_MS);
  }
  function stopRest() {
    clearTimeout(timer);
    document.removeEventListener('pointerdown', again, true);
  }
  function again({ clientX: x, clientY: y }: PointerEvent) {
    if (area && x >= area.left && x <= area.right && y >= area.top && y <= area.bottom) rest();
  }
  function release() {
    document.addEventListener('pointerdown', again, true);
    rest();
    fade(prev, 1);
  }
  return {
    show(on) {
      if (!on) {
        if (grown)
          fade(more, 0, () => {
            shrink();
            release();
          });
        else if (prev) release();
        return;
      }
      stopRest();
      if (grown) return fade(more, 1);
      prev ??= btn.previousElementSibling as HTMLElement | null;
      if (prev) prev.inert = true;
      fade(prev, 0, grow);
    },
    end() {
      fading?.cancel();
      shrink();
      if (prev) release();
    },
  };
}
