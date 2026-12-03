import { bus } from './bus';
import { ReplayCounter } from './replay';

/* 会话列表的变化（新会话、未读数变了、整批换了）被推了几次：实时的和按现场补发的（刷新、重连、整批换数据）分开数，
   「会话」卡片据此判断「未读数」换成「会话数」要不要放换字的动画：补发的不放（model/replay.ts、swap-rules.ts）。
   补发的路径（sync.ts 的 applyReset、applyResync）自己包进 asReplay；别的变化（SSE 推来的行、标已读）是实时的。
   在总线上订阅，只算会让列表变的几个事件 */
export const convFx = new ReplayCounter();
for (const t of ['conv:add', 'conv:update', 'conv:remove', 'unread', 'data:reset'] as const)
  bus.on(t, () => convFx.bump());
