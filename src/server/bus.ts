import type { ConversationEvent, Task } from '../core/index.js';
import type { StorageChange } from './observed-storage.js';
import type { ReplyReach } from './sessions.js';
import type { AvatarEvent } from './types.js';

// 事件总线（ADR-0049）的总表：核心服务内部的单向通知，发出的一方不等、不取结果；要结果的直接调用，不经这里。写入成功以后
// 才发；不落库、不补发，载荷以类型和编号为主，要内容的订阅者自己去读。面板、插件都不能直接订阅。实现在
// components/host.ts，底座、组件都只认这里的类型

/** 事件名 → 载荷。加一种就在这里加一行，写明谁发、什么时候发 */
export type BusEvents = {
  /**
   * 会话管理发：一次回复结束（读完、出错或被取消），这时核心已经写好历史。replyId 是回复的消息 id，还没开始就失败的没有；
   * reach 是这次读到哪里、说没说成，没读历史就结束的没有
   */
  'reply:end': { conversationId: string; replyId?: string; reach?: ReplyReach };
  /** 标题、标题摘要发：会话列表里的这一行变了，又不是经存储写入的（生成好的标题存在 web.db 里） */
  'conversation:changed': { conversationId: string };
  /** 任务、标题摘要发：任务列表里的这一行变了，又不是经存储写入的（监听的检查状态在 feeds.db，标题在 web.db） */
  'task:changed': { conversationId: string; taskId: number };
  /**
   * 任务发：任务、监听的一条事件写进了会话。带着任务本身：订阅者要它写事件那一刻的样子，单次任务这以后就结束了
   */
  'task:event': { task: Task; event: ConversationEvent };
  /** 图片描述发：一张图离开了写描述的队列（写好、写不出，或没有结果）。url 是它在文件存储里的地址 */
  'image:settled': { url: string };
  /** 头像发：一个对象显示的头像变了（有了、换了、没了） */
  'avatar:changed': AvatarEvent;
  /** 底座发：主数据库写了东西（经包过一层的存储），写入成功以后 */
  'storage:changed': StorageChange;
  /**
   * 工具箱发：安装着的服务变了，有新装上的，或者换了凭据。recheck 是换了凭据的，上次失败正在等重试的可以马上再试
   */
  'services:changed': { recheck: readonly string[] };
  /** 插件宿主发：插件注册的东西变了（安装、卸载、重新安装以后）；工具箱这时还没有重建 */
  'plugins:changed': Record<string, never>;
  /** 底座发：设置改了，已经存好。names 是改了的、恢复默认的项 */
  'settings:changed': { names: readonly string[] };
};

/**
 * 总线。规矩：
 * - emit 当场照订阅的先后送给每个订阅者。一个订阅者抛错、返回的 Promise 失败只记日志，别的照收，发出的一方不知道；
 *   耗时的事由订阅者自己排队。
 * - 派发途中又发出的排在后面：眼下这一个送完全部订阅者以后才送，每个订阅者收到的先后都和发出的先后相同。所以在订阅者
 *   里 emit 时，返回的时候还没有送。
 * - 途中撤掉的订阅马上不再收到，眼下这一个还没轮到它的也不收；途中新加的从下一个开始收。
 */
export type Bus = {
  /** 订阅；返回撤销的函数 */
  on<N extends keyof BusEvents>(name: N, listener: (event: BusEvents[N]) => unknown): () => void;
  emit<N extends keyof BusEvents>(name: N, event: BusEvents[N]): void;
};
