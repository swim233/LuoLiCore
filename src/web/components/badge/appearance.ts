import { bus } from '../../model/bus';
import { isDown } from '../../model/link';
import { status } from '../../model/status';
import type { Desired, Look } from './look-rules';
import { desiredOf, isWork, sameLook } from './look-rules';

/* 徽记的「样子」：接在状态汇总（model/status.ts）后面的一层。
   状态汇总照旧实时（顶栏文字、弹出框、工具名、「此刻」部件、aria-label 都用它）；徽记画出来的样子由这里算，五处徽记订阅同一份，所以同一帧一起变。

   样子由三样合成：主状态、伴星数、离线。在状态后面加的东西：
   - 每个样子至少停 0.8 秒：停留期间来的变化只取最后一个，到时间再换；
   - 回复完（最后一个会话正常完成，整体从工作状态变回空闲）：闪一下，星星浮着留 3 秒再散回弯月（主状态 linger）；中止、等待被放弃、出错后都不闪，直接散回去；
   - 留 3 秒期间又被叫（等待合并）：星星保持浮着，取消「3 秒后散回弯月」；之后开始思考照常衔接，等待被放弃就散回弯月；
   - 离线优先：连不上 Telegram、或面板连不上核心服务（顶栏写「连接中断」）时主状态是 idle 加离线（云遮月），伴星散掉。 */

export type { Look, Main } from './look-rules';

export const HOLD = 800;
const LINGER = 3000;

const desired = (): Desired => desiredOf(status.snapshot(), isDown());

let displayed: Look = (() => {
  const d = desired();
  return { main: d.main, comps: d.comps, offline: d.offline };
})();
let shownAt = -Infinity;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
let lingerTimer: ReturnType<typeof setTimeout> | undefined;
let lingerUntil = 0;
/** 留 3 秒期间来了「等待合并」：不再等 3 秒到了散回弯月 */
let held = false;

const subs = new Set<(l: Look) => void>();
/** 订阅「画出来的样子」变了。徽记的控制器用 */
export function onLook(fn: (l: Look) => void) {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}
export const getLook = () => displayed;

/** 想要的样子，经过「回复完」「留 3 秒期间」的规则，成为此刻该画的样子 */
function resolve(d: Desired, cur: Look): Look {
  const dl: Look = { main: d.main, comps: d.comps, offline: d.offline };
  if (cur.main === 'linger') {
    if (!d.offline && d.main === 'waiting') {
      held = true;
      clearTimeout(lingerTimer);
      return cur;
    }
    if (!d.offline && d.main === 'idle') {
      if (held || performance.now() >= lingerUntil) return dl;
      return cur;
    }
    return dl;
  }
  if (!d.offline && d.main === 'idle' && d.end === 'end' && isWork(cur.main))
    return { main: 'linger', comps: 0, offline: false };
  return dl;
}

function show(next: Look) {
  const wasLinger = displayed.main === 'linger';
  displayed = next;
  shownAt = performance.now();
  held = false;
  clearTimeout(lingerTimer);
  if (next.main === 'linger') {
    lingerUntil = shownAt + LINGER;
    lingerTimer = setTimeout(reconcile, LINGER + 5);
  } else if (wasLinger) lingerUntil = 0;
  for (const f of [...subs]) {
    try {
      f(next);
    } catch (e) {
      console.error('[badge]', e);
    }
  }
}

/** 状态、停留变了：重新算此刻该画什么 */
function reconcile() {
  clearTimeout(holdTimer);
  holdTimer = undefined;
  const t = resolve(desired(), displayed);
  if (sameLook(t, displayed)) return;
  const wait = shownAt + HOLD - performance.now();
  if (wait > 0) {
    holdTimer = setTimeout(reconcile, wait + 5);
    return;
  }
  show(t);
}

bus.on('status', reconcile);
bus.on('link', reconcile);
