import { bus } from './bus';
import { createStore, useStore } from '@luoli/ui/store';

/* 和洛璃服务的连接：loading（第一次的数据还没到）、ready、down（连不上，会自动重连，连上后恢复）。
   开发模式的模拟数据源始终是 ready。
   retrying：用户点了「立即重连」，这一次重连还没有结果（左上角的钮这时不能再点）；有结果（连上了、又失败了）就结束，
   但至少留 RETRY_HOLD_MS，免得失败得太快、钮闪一下什么也没看见 */
export type LinkPhase = 'loading' | 'ready' | 'down';
export const link = createStore<{ phase: LinkPhase; retrying: boolean }>({
  phase: 'ready',
  retrying: false,
});

export const RETRY_HOLD_MS = 700;
let retryStart = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

/** 连接状态有了结果（连上了、没连上）：重连这一次也结束，不满 RETRY_HOLD_MS 的等满 */
function endRetry(phase: LinkPhase) {
  const cur = link.get();
  if (cur.phase !== phase) {
    link.set({ phase });
    bus.emit('link');
  }
  if (!link.get().retrying) return;
  const wait = retryStart + RETRY_HOLD_MS - Date.now();
  clearTimeout(retryTimer);
  if (wait <= 0) link.set({ retrying: false });
  else retryTimer = setTimeout(() => link.set({ retrying: false }), wait);
}

export function setLink(phase: LinkPhase) {
  if (link.get().phase === phase && !link.get().retrying) return;
  endRetry(phase);
}
/** 用户点了「立即重连」：连接断着、这次重连还没有结果时才算 */
export function beginRetry(): boolean {
  const s = link.get();
  if (s.phase !== 'down' || s.retrying) return false;
  retryStart = Date.now();
  clearTimeout(retryTimer);
  link.set({ retrying: true });
  return true;
}
/** 连不上核心服务（写操作这时不发或报「未响应」，各个 store 自己定） */
export const isDown = (): boolean => link.get().phase === 'down';
export const useLinkPhase = () => useStore(link, (s) => s.phase);
export const useRetrying = () => useStore(link, (s) => s.retrying);

/** 一个部件的数据现在怎么显示：手上有（取到过）就显示手上的，连不上时也一样（左上角说过了，部件里不另写）；
    没有时：第一次的数据还在路上写「加载中」，第一次取就连不上写「读取失败」加「重试」 */
type LoadView = 'data' | 'loading' | 'failed';
export const loadViewOf = (phase: LinkPhase, hasData: boolean): LoadView =>
  hasData ? 'data' : phase === 'down' ? 'failed' : 'loading';
