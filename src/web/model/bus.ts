import type { Conversation, ImageInfo, MsgRow } from './types';
import type { Snap } from './status';
import type {
  LiveState,
  LiveTask,
  LiveToolOutput,
  MemoryMergeResult,
  ToolSkipped,
} from '../../server/types';

/* 事件总线：数据层（db、status、nowModel）和部件之间的事件。服务端推来的事件由数据源转成这里的事件（live-feed.ts、sync.ts），部件不直接认服务的事件。
   下面每个事件什么时候发、谁发；带哪些字段只在 BusEvents 的类型里写。

   回复的过程（live-feed.ts 转自服务的 live 事件；刷新、重连时按现场重建，进行中的回复已有的部分也按这些事件补发一遍）：
     reply:wait     Telegram 里被触发，进入等待合并
     reply:start    回复开始
     reply:state    这个回复此刻的状态（服务给的，以它为准）
     reply:queued   回复中又被触发，发出后再回复一次（合并回复）；网页会话是生成中又发了消息
     reply:dequeue  网页会话排队的补回复取消了（发消息的请求断开、中止）
     reply:info     replyInfo.ts 发：这个会话进行中的回复的详情（思考秒数、工具摘要与耗时、排队）变了
     reply:cancel   等待合并被放弃，不回复了
     reply:think    开始一段思考
     reply:thinkDelta 思考逐段到
     reply:thinkEnd 这段思考结束
     reply:delta    输出了一段文字
     tool:start     一次工具调用开始
     tool:end       一次工具调用结束
     reply:retry    请求失败、正在重试
     reply:switch   换了模型来源，下一次请求发给另一家
     reply:reset    流中途出错、重新生成：这之后的行作废
     reply:error    回复出错结束
     reply:abort    回复被中止
     reply:end      回复正常完成，或「自行决定」的回复被丢掉
   消息与会话（sync.ts）：
     message        会话里记录了一条新消息（改已有的消息不发）
     conv:add / conv:update   会话列表里新增了一行、有一行变了
     conv:remove    会话没了（开发模式的演示里换成无网页对话的数据；断线重连后对账，发现服务里已经没有这个会话）
     unread         一个会话的未读数变了
     memory:update  一个会话的记忆条数变了
     memory:merged  memory.ts 发：本页点的合并往事做完了（merge_end 到了）；定时的合并、别处点的不发
     conv:messages  某个会话已取到的消息、段或加载状态变了
     today:update   数据统计有了新数据
     history:update 过去各天的汇总取到了、取失败了
     tasks:update   任务有了变化（整批换了、新建、到点、完成、取消）
     data:reset     会话与数据统计整批换掉了（第一次连上、开发模式切换数据）
   服务的状态（live-feed.ts 的 applyStatus）：
     bot:online / bot:offline   连得上、连不上 Telegram
     assistant      who.ts 发：助手的名字、唤醒词变了
     link           link.ts 发：和核心服务的连接状态变了
     status         status.ts 发：汇总后的状态
   网页对话（widgets/chat）：
     chat:flight    发给服务的请求有了变化（发出、有了回复、结束）
     chat:sent      发出了一次请求（发消息、重试）：时间线收到后滚到最底下
     chat:draft     输入框的草稿（文字、待发的图片、上传状态）变了 */
type Empty = Record<string, never>;
export interface BusEvents {
  message: { convId: string; row: MsgRow | null; trigger?: boolean };
  'reply:wait': {
    convId: string;
    replyId?: string;
    /** 不等待合并 */
    noWait?: boolean;
    at?: number;
    replay?: boolean;
  };
  'reply:start': {
    convId: string;
    replyId: string;
    at?: number;
    /** 开始时就已经有排队的消息（again、queuedFrom） */
    again?: boolean;
    queuedFrom?: number;
    /** 任务到点触发的回复：是哪几个任务 */
    tasks?: LiveTask[];
    /** 按现场重建时补发的（刷新、重连时正在进行的回复），不是刚发生的事 */
    replay?: boolean;
  };
  'reply:state': { convId: string; replyId?: string; state: LiveState; tool?: string };
  /** queuedFrom：排队的消息从第几条起（网页会话） */
  'reply:queued': { convId: string; replyId?: string; queuedFrom?: number };
  'reply:dequeue': { convId: string };
  'reply:info': { convId: string };
  'reply:cancel': { convId: string };
  /** step：第几步（live 事件里的）；没有时不记步数 */
  'reply:think': { convId: string; replyId: string; part?: number; at?: number; step?: number };
  /** 思考逐段到：part 是第几段，text 是这一段新增的字 */
  'reply:thinkDelta': { convId: string; replyId: string; part: number; text: string };
  'reply:thinkEnd': { convId: string; replyId: string; sec: number; text: string };
  'reply:delta': {
    convId: string;
    replyId: string;
    text: string;
    /** 第几段：换了一段就是新的一行 */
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
    /** 参数（服务给的 JSON 字符串，可能被截断） */
    input?: string;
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
    output?: LiveToolOutput;
    skipped?: ToolSkipped;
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
  /** text 是核心服务写好的一句（哪里失败、改用了哪一家），照着显示 */
  'reply:switch': { convId: string; replyId: string; text: string; at: number };
  /** keep：parts 只留前 keep 段，后面的行作废 */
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
    /** 「自行决定」的回复（监听的或定时的）里洛璃回了约定的标记，什么都没发出、没写入：「此刻」写「未回复」，徽记不闪、直接回弯月，没有星尘 */
    discarded?: true;
  };
  'bot:online': Empty;
  'bot:offline': { lastOnlineAt?: number | null };
  assistant: Empty;
  'conv:add': { conv: Conversation };
  'conv:remove': { id: string };
  'conv:update': { id: string };
  /** 会话的名字变了（来新消息不算） */
  'conv:rename': { id: string };
  /** 一个会话的记忆条数变了（会话行里的 memories）；记忆列表的变化在 memory.ts 自己的状态里 */
  'memory:update': { convId: string };
  'memory:merged': { convId: string; result: MemoryMergeResult };
  unread: { convId: string };
  'data:reset': Empty;
  'conv:messages': { convId: string };
  'today:update': Empty;
  'history:update': Empty;
  'tasks:update': Empty;
  link: Empty;
  'chat:flight': Empty;
  /** convId：发给的会话；新对话（还没建）是 null */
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
