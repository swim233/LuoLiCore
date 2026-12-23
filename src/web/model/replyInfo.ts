import type { ToolSkipped } from '../../server/types';
import { bus } from './bus';
import type { ImageInfo } from './types';

/* 每个会话里进行中的回复的详情，从总线事件（live-feed.ts 由服务的 live 事件转来）里记下来：
   - 有没有进行中的回复（包括等着补的那次）：网页会话输入区的「中止」按钮、发送按钮的状态看它，几个标签页一致；
   - 排队：网页会话生成中又发了消息，排队的消息从第几条起（queuedFrom），网页会话里这些消息标「排队中」；
   - 思考用了几秒、工具的显示名、一句话摘要与耗时、工具结果里的图片：服务端打的时间和算出的摘要。
     自己这个标签页里正在逐字出的那条回复，时间线里的气泡用它们（流里没有这些）；回复写入历史后，气泡改用历史消息里的同样的数据。
   回复结束后详情留着，到这个会话的下一次回复开始才清掉。
   出错的原因：回复出错时服务推来的「回复结束」里带的那一句（「请求失败（429）」，或错误说明的第一行，服务已经抹掉密钥）。
   按会话记最近一次，到这个会话的下一次回复开始就清掉；只留在页面的状态里，刷新以后没有；这一句没带时也不记（面板不自己拼）。
   出错的气泡、出错的回复用它写「原因：…」（failureOfRow、failureOfReq）。 */
interface ToolLive {
  part?: number;
  /** 工具的显示名（没写显示名的工具没有，气泡里显示工具名） */
  title?: string;
  summary?: string;
  ms?: number;
  ok?: boolean;
  error?: string;
  images?: ImageInfo[];
  skipped?: ToolSkipped;
}
export interface ReplyEntry {
  /** 回复进行中（含排队等着补的那次） */
  active: boolean;
  replyId?: string;
  /** 思考，按出现的顺序；part 是服务现场里的下标 */
  reasonings: { part: number; sec?: number }[];
  tools: Map<string, ToolLive>;
  /** 排队的消息从这个序号起（还没被回复看到） */
  queuedFrom?: number;
}

const entries = new Map<string, ReplyEntry>();

/** 一个会话最近一次出错的原因：哪次回复（回复 id，事件里没带就是空字符串）、写好的一句话 */
interface ReplyFailure {
  replyId: string;
  text: string;
}
const failures = new Map<string, ReplyFailure>();

/** 这个会话记下的出错原因，对得上历史里这条助手消息（id 一定知道）才给：回复 id 要一样 */
export function failureOfRow(f: ReplyFailure | undefined, rowId: string): string | undefined {
  return f && f.replyId && f.replyId === rowId ? f.text : undefined;
}
/** 这个标签页发的请求出错的气泡：请求的回复 id（一开始就失败、没有 start 段的没有）和记下的回复 id 两边只要有一边不知道，就算对得上
    （出错后留着的请求最多一个，这个会话的下一次回复开始，记下的原因就清掉了）；两边都知道的要一样 */
export function failureOfReq(f: ReplyFailure | undefined, replyId: string | undefined) {
  if (!f) return undefined;
  return !f.replyId || !replyId || f.replyId === replyId ? f.text : undefined;
}
const fresh = (): ReplyEntry => ({ active: true, reasonings: [], tools: new Map() });
const touch = (convId: string) => {
  let e = entries.get(convId);
  if (!e) entries.set(convId, (e = fresh()));
  else e.active = true;
  return e;
};
const changed = (convId: string) => bus.emit('reply:info', { convId });

bus.on('reply:wait', ({ convId }) => {
  touch(convId);
  changed(convId);
});
bus.on('reply:start', ({ convId, replyId, queuedFrom }) => {
  const e: ReplyEntry = { ...fresh(), replyId, queuedFrom };
  entries.set(convId, e);
  failures.delete(convId);
  changed(convId);
});
bus.on('reply:queued', ({ convId, queuedFrom }) => {
  const e = touch(convId);
  if (queuedFrom !== undefined) e.queuedFrom = queuedFrom;
  changed(convId);
});
bus.on('reply:dequeue', ({ convId }) => {
  const e = entries.get(convId);
  if (!e) return;
  delete e.queuedFrom;
  changed(convId);
});
bus.on('reply:think', ({ convId, part }) => {
  const e = touch(convId);
  e.reasonings.push({ part: part ?? e.reasonings.length });
  changed(convId);
});
bus.on('reply:thinkEnd', ({ convId, sec }) => {
  const e = entries.get(convId);
  const open = e?.reasonings.findLast((r) => r.sec === undefined);
  if (!e || !open) return;
  open.sec = sec;
  changed(convId);
});
bus.on('tool:start', ({ convId, callId, title, summary, part }) => {
  const e = touch(convId);
  e.tools.set(callId, { part, title, summary });
  changed(convId);
});
bus.on('tool:end', ({ convId, callId, ok, ms, error, images, summary, skipped }) => {
  const e = touch(convId);
  const t = e.tools.get(callId) ?? {};
  e.tools.set(callId, { ...t, ok, ms, error, images, skipped, summary: summary ?? t.summary });
  changed(convId);
});
// 流中途出错、重新生成：这一步已有的内容作废，只留前 keep 段
bus.on('reply:reset', ({ convId, keep }) => {
  const e = entries.get(convId);
  if (!e) return;
  e.reasonings = e.reasonings.filter((r) => r.part < keep);
  for (const [id, t] of e.tools) if (t.part !== undefined && t.part >= keep) e.tools.delete(id);
  changed(convId);
});
const ended = ({ convId }: { convId: string }) => {
  const e = entries.get(convId);
  if (!e) return;
  e.active = false;
  delete e.queuedFrom;
  changed(convId);
};
bus.on('reply:end', ended);
bus.on('reply:abort', ended);
// 记下原因要在 ended（它推 reply:info，时间线里的气泡据此重画）之前
bus.on('reply:error', (ev) => {
  const text = ev.message?.trim();
  if (text) failures.set(ev.convId, { replyId: ev.replyId, text });
  else failures.delete(ev.convId);
  ended(ev);
  if (!entries.has(ev.convId)) changed(ev.convId);
});
bus.on('reply:cancel', ({ convId }) => {
  if (!entries.delete(convId)) return;
  changed(convId);
});

export const replyInfo = {
  /** 这个会话有进行中的回复（含排队等着补的那次） */
  active: (convId: string | null | undefined) => !!convId && !!entries.get(convId)?.active,
  /** 排队的消息从第几条起；没有排队时为 undefined */
  queuedFrom: (convId: string | null | undefined) =>
    convId ? entries.get(convId)?.queuedFrom : undefined,
  details: (convId: string | null | undefined) => (convId ? entries.get(convId) : undefined),
  /** 这个会话历史里这条出错的助手消息的原因（没有记下、对不上时没有） */
  failureOfRow: (convId: string, rowId: string) => failureOfRow(failures.get(convId), rowId),
  /** 这个会话这个标签页发的请求（回复 id 可能还不知道）出错的原因 */
  failureOfReq: (convId: string, replyId: string | undefined) =>
    failureOfReq(failures.get(convId), replyId),
  /** 按服务的现场校正（连上、重连时）：现场里没有的会话，回复已经结束了（断开期间结束的） */
  reconcile(live: Set<string>) {
    for (const [id, e] of entries)
      if (!live.has(id) && e.active) {
        e.active = false;
        delete e.queuedFrom;
        changed(id);
      }
  },
  /** 全部清掉（开发模式切换数据） */
  reset() {
    entries.clear();
    failures.clear();
  },
};
