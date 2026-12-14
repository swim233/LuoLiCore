import { desk } from '../state/desk';
import { morphStore } from '../shell/morph';

/* 开发模式的检查（正式构建里没有这个文件）：全屏开着、形变走完以后，桌面（.app）里不该还有循环不停的动画在跑，
   它们在暗层后面白白每帧重算样式。停它们靠 styles/app.css 里按类名列的 .fs-open .app :is(…) 规则；
   新加的循环动画要是出现在桌面卡片里却没加进清单，这里就在控制台报出动画名和元素。
   什么时候查：每次形变走完（全屏开着）、之后每 3 秒；同一个动画在同一处只报一次，退出全屏后重新计。 */
const EVERY = 3000;
const warned = new Set<string>();

function describe(el: Element) {
  const bits: string[] = [];
  for (let e: Element | null = el, n = 0; e && n < 3; e = e.parentElement, n++) {
    if (e.classList.contains('app')) break;
    bits.push(
      e.tagName.toLowerCase() +
        [...e.classList]
          .slice(0, 2)
          .map((c) => '.' + c)
          .join(''),
    );
  }
  const card = el.closest<HTMLElement>('.w[data-id]')?.dataset.id;
  return bits.join(' < ') + (card ? `（${card} 卡片里）` : '');
}

function check() {
  if (!desk.get().full || morphStore.get().list.some((m) => !m.dead)) return;
  const app = document.querySelector('.app');
  if (!app) return;
  for (const a of document.getAnimations()) {
    const effect = a.effect as KeyframeEffect | null;
    const target = effect?.target;
    if (!effect || !target || !app.contains(target) || a.playState !== 'running') continue;
    if (effect.getComputedTiming().iterations !== Infinity) continue;
    const name = a instanceof CSSAnimation ? a.animationName : a.id || '（脚本建的动画）';
    const where = describe(target);
    const key = `${name}|${where}`;
    if (warned.has(key)) continue;
    warned.add(key);
    const hint =
      a instanceof CSSAnimation
        ? '把它的类名加进 styles/app.css 里 .fs-open .app :is(…) 的清单（它盖着看不见，不用白白重算）。'
        : '这是脚本建的网页动画，类名清单管不到：要在进全屏时自己暂停（或取消），退出时再接着走。';
    console.warn(
      `[开发检查] 全屏期间桌面（.app）里有循环不停的动画在跑：${name}，在 ${where}。${hint}`,
      target,
    );
  }
}

export function installLoopAnimCheck() {
  let timer: ReturnType<typeof setInterval> | undefined;
  let later: ReturnType<typeof setTimeout> | undefined;
  desk.subscribe(() => {
    if (desk.get().full) timer ??= setInterval(check, EVERY);
    else {
      clearInterval(timer);
      timer = undefined;
      warned.clear();
    }
  });
  /* 形变走完那一刻：样式规则已经生效，稍等一拍再查 */
  morphStore.subscribe(() => {
    if (morphStore.get().list.some((m) => !m.dead)) return;
    clearTimeout(later);
    later = setTimeout(check, 150);
  });
}
