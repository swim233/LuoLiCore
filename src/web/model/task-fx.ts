import { bus } from './bus';
import { ReplayCounter } from './replay';

/* 任务的变化（新建、到点、完成、取消、整批换了）被推了几次：实时的和按现场补发的（刷新、重连、整批换数据）分开数，
   「任务」卡片据此判断大字的单位换了（分钟后 → 小时后、有定时任务 ↔ 只有监听任务）要不要放换字的动画：补发的不放（model/replay.ts、swap-rules.ts）。
   补发的路径（sync.ts 的 applyReset、applyTasks）自己包进 asReplay；别的变化（SSE 推来的任务行、取消）是实时的。
   时间过去了单位自己换（61 分钟 → 59 分钟）不经过这里：没有人推数据，算实时的，照常放。 */
export const taskFx = new ReplayCounter();
bus.on('tasks:update', () => taskFx.bump());
