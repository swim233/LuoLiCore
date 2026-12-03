import type { Mark } from './swap-rules';

/* 数据变化的「实时」与「按现场补发」分开数（刷新、重连、整批换数据时的变化不放换字的动画，见 swap-rules.ts）。
   补发的和实时的变化可能落在同一拍里（React 只画一次），所以不能只看这一拍有没有变化，要两个计数分开数：
   bump() 在每一次数据变化时调；asReplay(fn) 里（同步执行期间，可以嵌套）的 bump 算补发的；mark() 给界面在每次渲染时取一份。
   状态汇总（model/status.ts）和会话列表（model/conv-fx.ts）各用一份。 */
export class ReplayCounter {
  private depth = 0;
  private liveN = 0;
  private replayN = 0;
  get replaying() {
    return this.depth > 0;
  }
  asReplay<T>(fn: () => T): T {
    this.depth++;
    try {
      return fn();
    } finally {
      this.depth--;
    }
  }
  bump() {
    if (this.depth > 0) this.replayN++;
    else this.liveN++;
  }
  mark(): Mark {
    return { live: this.liveN, replay: this.replayN };
  }
}
