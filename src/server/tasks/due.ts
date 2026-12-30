// 到点、worker 做完、插件写了事件时交给前端的一次触发是什么样子：任务服务写好事件以后给出（workerEvents、pluginEvent 在
// service.ts），监听的引擎、worker、各平台的前端都用它

/**
 * 到点的一个任务：前端据此在「此刻」标出。platformMessageId 是任务来源消息在平台上的 id
 * （Telegram 的回复引用它）；来源没有时没有。event：监听任务写的是哪种事件（monitor 查到了新的东西，
 * monitor-failed 连续查不到）；定时任务没有。decide：处理方式是自行决定的任务触发了：监听任务查到了新的
 * 东西（event 为 monitor），或者定时任务到点（没有 event），或者派出这批 worker 的回复本来就是自行决定的；监听失败、
 * 插件写的事件不会有。一轮回复的触发全是这样的任务时，这一轮是「自行决定」的回复
 */
export type DueTask = {
  id: number;
  /** 任务的编号，给模型、给人看的写法（`#a3f9c2`） */
  ref: string;
  action: string;
  platformMessageId?: string;
  /**
   * plugin：不是任务，是插件写了一条事件、要她回一次（ADR-0030，见 pluginEvent）：id 是负数（这次运行里每条不同，
   * 不会和任务的 id 撞），ref 是空的，action 是正文的开头（不带「来自插件 …：」）。
   * worker、worker-voided：不是任务，是她派出的一批 worker 在后台做完了、核心服务重启而作废了，要她说一声（见
   * workerEvents）：id 同样是负数，ref 是其中第一个 worker 的编号，action 是它的工作说明的开头
   */
  event?: 'monitor' | 'monitor-failed' | 'plugin' | 'worker' | 'worker-voided';
  /** event 为 plugin 时：是哪个插件写的 */
  plugin?: string;
  decide?: true;
};

/**
 * worker 的一条事件（见 workerEvents）：id 是要写的那条消息的 id，由调用方先定好、记下；ref、action、platformMessageId、
 * decide 同 DueTask
 */
export type WorkerEvent = {
  id: string;
  /** worker-stopped 只写进会话，不叫她说 */
  type: 'worker' | 'worker-stopped' | 'worker-voided';
  text: string;
} & Pick<DueTask, 'ref' | 'action' | 'platformMessageId' | 'decide'>;

/**
 * 交给前端的一次到点：这个会话有任务到点了，事件已经写进去，前端当作一次触发。同一个会话同时到点的
 * 几个任务合在一次里（各写各的事件，前端照合并的规矩只回复一次）
 */
export type TaskDue = {
  conversationId: string;
  /** 按先后 */
  tasks: DueTask[];
  /** 这次写进去的第一条事件的序号；读不到时没有 */
  fromSeq?: number;
  /** 写了不止一条时，最后一条的序号；读不到时没有（见 lastSeqOf） */
  toSeq?: number;
};

/** 这次写进去的最后一条事件的序号：比它大的回复读历史时，这几条都读到了。拿不准时没有 */
export const lastSeqOf = ({ tasks, fromSeq, toSeq }: TaskDue): number | undefined =>
  toSeq ?? (tasks.length === 1 ? fromSeq : undefined);
