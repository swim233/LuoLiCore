import type { Conversation, ImageInfo, MsgRow } from './types';
import type { Snap } from './status';
import type { LiveState, LiveTask, MemoryMergeResult } from '../../server/types';

/* 事件总线：数据层（db、status、nowModel）和部件之间的事件。服务端推来的事件由数据源转成这里的事件（live-feed.ts、sync.ts），部件不直接认服务的事件。
   事件：
     message        {convId, row, trigger}       新消息（记录到会话）
     reply:wait     {convId, replyId?, noWait, at?, replay?}  Telegram 被触发，进入等待合并（noWait：不等待）
     reply:start    {convId, replyId, at?, again?, queuedFrom?, tasks?, replay?}  回复开始（again、queuedFrom：开始时就已经有排队的消息；
                                                 tasks：任务到点触发的，是哪几个任务）
                                                 replay：按现场重建时补发的（刷新、重连时正在进行的回复），不是刚发生的事
     reply:state    {convId, replyId?, state, tool?}  这个回复此刻的状态（服务给的，以它为准）
     reply:queued   {convId, replyId?, queuedFrom?}  回复中又被触发，发出后再回复一次（合并回复）；网页会话是生成中又发了消息，
                                                 queuedFrom 是排队的消息从第几条起
     reply:dequeue  {convId}                     网页会话排队的补回复取消了（发消息的请求断开、中止）
     reply:info     {convId}                     这个会话进行中的回复的详情（思考秒数、工具摘要与耗时、排队）变了
     reply:cancel   {convId}                     等待合并被放弃，不回复了
     reply:think    {convId, replyId, part?, at?, step?}  开始一段思考（step：第几步，live 事件里的，没有时不记步数）
     reply:thinkEnd {convId, replyId, sec, text}   这段思考结束
     reply:delta    {convId, replyId, text, part?, at?}  输出片段（part：第几段，换了一段就是新的一行）
     tool:start     {convId, replyId, callId, name, title?, label?, summary?, part?, at?}  title：工具的显示名（没有时界面显示 name）
     tool:end       {convId, replyId, callId, ok, ms, error?, images?, summary?}
     reply:retry    {convId, replyId, attempt, max, status?, phase?}
     reply:reset    {convId, replyId, keep}      流中途出错、重新生成：parts 只留前 keep 段，后面的行作废
     reply:error    {convId, replyId, status, message?, row?}
     reply:abort    {convId, replyId, row?}
     reply:end      {convId, replyId, ms, usage, row?, discarded?}  正常完成；discarded：「自行决定」的回复（监听的或定时的）里洛璃回了约定的标记，
                                                 什么都没发出、没写入（「此刻」写「未回复」，徽记不闪、直接回弯月，没有星尘）
     bot:online / bot:offline {lastOnlineAt?}    连得上、连不上 Telegram
     assistant                                   助手的名字、唤醒词变了
     conv:add {conv} / conv:remove {id} / conv:update {id} / unread {convId} / data:reset {}
     memory:update {convId}   这个会话的记忆条数变了
     memory:merged {convId, result}  本页点的立即合并做完了（merge_end 到了）；定时的合并、别处点的不发
     conv:messages {convId}   某个会话已取到的消息、段或加载状态变了
     today:update             今日概况有了新数据
     tasks:update             任务有了变化（整批换了、新建、到点、完成、取消）
     link                     和洛璃服务的连接状态变了
     chat:flight    网页对话里发给服务的请求有了变化（发出、有了回复、结束）
     chat:sent      网页对话里发出了一次请求（发消息、重试）：convId 是它发给的会话，新对话（还没建）是 null；时间线收到后滚到最底下
     chat:draft     输入框的草稿（文字、待发的图片、上传状态）变了
     status         汇总后的状态（status.ts 算出） */
type Empty = Record<string, never>;
export interface BusEvents {
  message: { convId: string; row: MsgRow | null; trigger?: boolean };
  'reply:wait': {
    convId: string;
    replyId?: string;
    noWait?: boolean;
    at?: number;
    replay?: boolean;
  };
  'reply:start': {
    convId: string;
    replyId: string;
    at?: number;
    again?: boolean;
    queuedFrom?: number;
    tasks?: LiveTask[];
    replay?: boolean;
  };
  'reply:state': { convId: string; replyId?: string; state: LiveState; tool?: string };
  'reply:queued': { convId: string; replyId?: string; queuedFrom?: number };
  'reply:dequeue': { convId: string };
  'reply:info': { convId: string };
  'reply:cancel': { convId: string };
  'reply:think': { convId: string; replyId: string; part?: number; at?: number; step?: number };
  'reply:thinkEnd': { convId: string; replyId: string; sec: number; text: string };
  'reply:delta': {
    convId: string;
    replyId: string;
    text: string;
    part?: number;
    at?: number;
    step?: number;
  };
  'tool:start': {
    convId: string;
    replyId: string;
    callId: string;
    name: string;
    /** 工具的显示名（服务给的，ADR-0019）；没写显示名的工具没有，界面显示 name */
    title?: string;
    label?: string;
    summary?: string;
    part?: number;
    at?: number;
    /** 第几步（服务事件里的 step，一步是向模型发一次请求）：「此刻」右栏的步数 */
    step?: number;
  };
  'tool:end': {
    convId: string;
    replyId: string;
    callId: string;
    ok: boolean;
    ms: number;
    error?: string;
    images?: ImageInfo[];
    summary?: string;
  };
  'reply:retry': {
    convId: string;
    replyId: string;
    attempt: number;
    max: number;
    status?: number;
    phase?: 'request' | 'stream';
    at?: number;
  };
  'reply:reset': { convId: string; replyId: string; keep: number };
  'reply:error': {
    convId: string;
    replyId: string;
    status?: number;
    message?: string;
    row?: MsgRow | null;
  };
  'reply:abort': { convId: string; replyId: string; row?: MsgRow | null };
  'reply:end': {
    convId: string;
    replyId: string;
    ms: number;
    usage: { input?: number; cache?: number; output?: number };
    row?: MsgRow | null;
    discarded?: true;
  };
  'bot:online': Empty;
  'bot:offline': { lastOnlineAt?: number | null };
  assistant: Empty;
  'conv:add': { conv: Conversation };
  'conv:remove': { id: string };
  'conv:update': { id: string };
  /** 一个会话的记忆条数变了（会话行里的 memories）；记忆列表的变化在 memory.ts 自己的状态里 */
  'memory:update': { convId: string };
  'memory:merged': { convId: string; result: MemoryMergeResult };
  unread: { convId: string };
  'data:reset': Empty;
  'conv:messages': { convId: string };
  'today:update': Empty;
  'tasks:update': Empty;
  link: Empty;
  'chat:flight': Empty;
  'chat:sent': { convId: string | null };
  'chat:draft': Empty;
  status: Snap;
}
export type BusEventName = keyof BusEvents;
type Fn<K extends BusEventName> = (payload: BusEvents[K]) => void;
const map = new Map<BusEventName, Set<Fn<never>>>();
export const bus = {
  on<K extends BusEventName>(type: K, fn: Fn<K>) {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type)!.add(fn as Fn<never>);
    return () => {
      map.get(type)!.delete(fn as Fn<never>);
    };
  },
  emit<K extends BusEventName>(type: K, payload: BusEvents[K] = {} as BusEvents[K]) {
    const set = map.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        (fn as Fn<K>)(payload);
      } catch (e) {
        console.error('[bus]', type, e);
      }
    }
  },
};
