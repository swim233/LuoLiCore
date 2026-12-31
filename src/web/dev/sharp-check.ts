import { morphStore, motionBusy } from '../shell/morph';

/* 开发模式的检查（正式构建里没有这个文件）：动画停下以后，字的各级上级不该还留着 will-change、transform、filter 或小于 1 的不透明度。
   留着的话浏览器把这一块当成单独的一层贴上去，在 125% 这样的缩放下落不到设备像素上，字就发虚。
   什么时候查：形变走完、过渡和动画结束后，另外每 4 秒查一次（脚本建的动画结束时没有事件）。
   还在走的动画所在的那几块跳过；循环不停的动画也算在走。同一处只报一次。
   不算的：用不了的控件（整块淡一半是它的样子，不是动画剩下的）、svg 里面的坐标变换、演示面板自己。 */
const EVERY = 4000;
const QUIET = 200;
/** 隔这么久再看一眼，值没变才算残留：脚本逐帧推着走的（列表换位）查不出它在动 */
const AGAIN = 150;
const SKIP = ':disabled, [data-disabled], [aria-disabled="true"], #demo, #demo-toggle';
const warned = new Set<string>();

/** 这个元素自己有没有会让字发虚的东西；有就写成一句 */
function fault(el: Element): string {
  const s = getComputedStyle(el);
  const bad: string[] = [];
  if (!/^(auto|scroll-position|contents)$/.test(s.willChange))
    bad.push(`will-change: ${s.willChange}`);
  for (const k of ['transform', 'translate', 'scale', 'rotate', 'filter'] as const)
    if (s[k] !== 'none') bad.push(`${k}: ${s[k]}`);
  if (Number(s.opacity) < 1) bad.push(`opacity: ${s.opacity}`);
  return bad.join('；');
}
const nameOf = (el: Element) =>
  el.tagName.toLowerCase() +
  (el.id ? `#${el.id}` : '') +
  [...el.classList]
    .slice(0, 3)
    .map((c) => `.${c}`)
    .join('');

/** 扫一遍看得见的字，返回出问题的上级（每个只算一次）和它的毛病 */
export function findBlurry(): Map<Element, string> {
  const running = new Set<Element>();
  for (const a of document.getAnimations()) {
    const t = (a.effect as KeyframeEffect | null)?.target;
    if (t && a.playState === 'running') running.add(t);
  }
  /* 每个元素的结论：null 是这一支不用查，'' 是没问题，别的是最近的有问题的上级 */
  const known = new Map<Element, Element | null | ''>();
  const faults = new Map<Element, string>();
  const verdict = (el: Element): Element | null | '' => {
    const seen = known.get(el);
    if (seen !== undefined) return seen;
    let out: Element | null | '' = null;
    if (!running.has(el) && !el.matches(SKIP)) {
      const up = el.parentElement ? verdict(el.parentElement) : '';
      const mine = up === null ? '' : fault(el);
      if (mine) faults.set(el, mine);
      out = up === null ? null : mine ? el : up;
    }
    known.set(el, out);
    return out;
  };
  const found = new Map<Element, string>();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.nodeValue?.trim()) continue;
    let el = n.parentElement!;
    if (el instanceof SVGElement) el = el.closest('svg')?.parentElement ?? el;
    const at = verdict(el);
    if (!at || found.has(at)) continue;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth)
      continue;
    found.set(at, faults.get(at)!);
  }
  return found;
}

let again: ReturnType<typeof setTimeout> | undefined;
function check() {
  if (motionBusy() || document.hidden) return;
  const first = findBlurry();
  clearTimeout(again);
  if (first.size) again = setTimeout(() => report(first), AGAIN);
}
function report(first: Map<Element, string>) {
  if (motionBusy() || document.hidden) return;
  for (const [el, why] of findBlurry()) {
    if (first.get(el) !== why) continue;
    const path = [el, el.parentElement, el.parentElement?.parentElement]
      .filter((e): e is Element => !!e && e !== document.body)
      .map(nameOf)
      .join(' < ');
    const key = `${path}|${why.replace(/[\d.]+/g, 'n')}`;
    if (warned.has(key)) continue;
    warned.add(key);
    console.warn(
      `[开发检查] 动画停下以后，字的上级还留着 ${why}，在 ${path}。字会发虚：停下时把它撤掉，位置改用 left、top 或版面摆。`,
      el,
    );
  }
}

export function installSharpCheck() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(check, QUIET);
  };
  morphStore.subscribe(() => !morphStore.get().busy && soon());
  for (const t of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel'] as const)
    document.addEventListener(t, soon, true);
  setInterval(() => requestIdleCallback(check), EVERY);
}
