import { modelFetch, type Captioner, type RelatedMemory, type Usage } from '../core/index.js';
import { createEntrances } from './entrances.js';
import type { TelegramAccess } from './plugin-host/core-modules.js';
import type { RequestCounts } from './request-counts.js';
import type { SavedFiles } from './send-files/saved-files.js';
import type { TailBlock } from './sessions.js';
import type { LiveTask } from './types.js';
import type {
  AvatarSource,
  ContactSource,
  GistSource,
  MonitorViewSource,
  WorkerSource,
} from './views.js';

// 登记的口子（ADR-0049）的总表：底座要用某个组件的东西时不引它，在这里开一个口子，由组件在 start 里登记，停止时撤掉
// （defer(slots.x.register(…))）。底座每次用到时现取，所以启动得晚的组件登记以后自然接上；没有人登记时照各个口子写的办。
// 只是通知、不要结果的走总线（见 bus.ts）

/** 一个口子，同时只有一方登记 */
export type Slot<T> = {
  /** 登记；返回撤掉的函数，只撤自己登记的这一份。已经有人登记时抛错 */
  register(value: T): () => void;
  /** 此刻登记着的 */
  current(): T | undefined;
};

/** title 是重复登记时报错里的叫法 */
export function createSlot<T>(title: string): Slot<T> {
  let held: { value: T } | undefined;
  return {
    register(value) {
      if (held) throw new Error(`${title}已登记，不可重复登记`);
      const mine = { value };
      held = mine;
      return () => {
        if (held === mine) held = undefined;
      };
    },
    current: () => held?.value,
  };
}

/** 会话管理用着的那几样图片描述的能力 */
export type CaptionQueue = Pick<Captioner, 'enabled' | 'request' | 'lookup' | 'wait'>;

export type Slots = ReturnType<typeof createSlots>;

/** 全部口子。加一个就在这里加一行，写明谁登记、没有人登记时怎样 */
export function createSlots() {
  return {
    /**
     * 请求末尾另加的几块。照这里的先后发给模型，不看谁先登记（和工具的先后不同，见 components/index.ts），插件的总在它们
     * 后面。没有登记的没有那一块
     */
    replyTail: {
      location: createSlot<TailBlock>('请求末尾的位置'),
      workers: createSlot<TailBlock>('请求末尾的 worker'),
    },
    /** worker：触发这次回复的几个事件另外花了多少，算在这次回复头上（见核心的 ReplyOptions.toolUsage）。没有时不算 */
    replyUsage:
      createSlot<(tasks: readonly LiveTask[] | undefined) => Usage | undefined>('回复另计的用量'),
    /** worker：一次回复是不是还没完（它派的还没结束也算）。没有时当作完了 */
    replyActive: createSlot<(replyId: string) => boolean>('回复是否结束的判断'),
    /** 图片描述：写描述的队列，所有会话共用。没有时当作开关关着，查不到描述（见 captionQueueOf） */
    captionQueue: createSlot<CaptionQueue>('图片描述的队列'),
    /**
     * 记忆：群聊的记忆里和 owner 有关的几条（ADR-0042），核心只在用合并后的那份记忆的会话里问（见 createConversation 的
     * relatedMemories）。没有时不附
     */
    relatedMemories: createSlot<() => Promise<readonly RelatedMemory[]>>('另附的群聊记忆'),
    /** 监听的库：每天的请求数。没有时一次都不放行，外部服务也不装（见 countsFrom） */
    requestCounts: createSlot<RequestCounts>('每天的请求次数'),
    /** 请求记录：发给模型的请求经它记下（见 modelFetchOf）。没有时直接发出 */
    modelFetch: createSlot<typeof globalThis.fetch>('模型请求的记录'),
    /** 任务：核心服务的时区改了以后重算周期任务的下次到点；做完才把今天的汇总和任务推给面板。没有时直接推 */
    timeZoneChanged: createSlot<() => Promise<void>>('时区变更后的任务重算'),
    /** 各平台的前端登记到点的入口，任务接上（见 entrances.ts） */
    entrances: createEntrances(),
    /** worker：它存的文件，发送文件的工具凭编号发。没有时编号当作网址 */
    savedFiles: createSlot<SavedFiles>('worker 保存的文件'),
    /** Telegram：连上以后插件的 ctx.telegram、登录通知用它发消息。没有时当作没连上 */
    telegram: createSlot<TelegramAccess>('Telegram 的消息收发'),
    /** 面板的数据里由各组件补上的几样（见 views.ts）。没有时照查不到的给 */
    views: {
      avatars: createSlot<AvatarSource>('头像来源'),
      contacts: createSlot<ContactSource>('联系人名单来源'),
      /** 标题摘要：任务和 worker 的标题 */
      gists: createSlot<GistSource>('任务和 worker 的标题来源'),
      workers: createSlot<WorkerSource>('worker 状态来源'),
      /** 任务：监听任务的描述和检查的状态 */
      monitors: createSlot<MonitorViewSource>('监听任务状态来源'),
    },
  };
}

/** 图片描述的队列，每次现取；没有登记时开关算关着，放进去的不管，什么都查不到 */
export const captionQueueOf = ({ captionQueue }: Pick<Slots, 'captionQueue'>): CaptionQueue => ({
  enabled: () => captionQueue.current()?.enabled() ?? false,
  request: (...args) => captionQueue.current()?.request(...args) ?? 0,
  lookup: async (urls) => (await captionQueue.current()?.lookup(urls)) ?? new Map<string, never>(),
  wait: async (...args) => (await captionQueue.current()?.wait(...args)) ?? 'settled',
});

/**
 * 发模型请求用的 fetch，固定的一个（模型对象按它建好以后一直用）：每次请求时看有没有登记，没有时直接发出（direct，测试里换成
 * 假的模型服务）
 */
export const modelFetchOf =
  (
    { modelFetch: recorded }: Pick<Slots, 'modelFetch'>,
    direct: typeof globalThis.fetch = modelFetch,
  ): typeof globalThis.fetch =>
  (input, init) =>
    (recorded.current() ?? direct)(input, init);
