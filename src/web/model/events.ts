import type { ApiMessage, MessagePreview, TaskBrief } from './types';
import type { LiveTask } from '../../server/types';

/* 事件：洛璃服务写进会话的、没有发言人的消息（任务触发、任务超时、监听触发、监听失败，插件写的，
   她派出的 worker 在后台做完了、作废了）。认它只看 message.metadata.event，不能按「没有 author」判断：网页会话里发言人没有 uid，但有名字。
   时间线里不画成气泡，是居中的一行灰字；会话列表的预览、「此刻」也用同一句 */
type EventType = NonNullable<MessagePreview['event']>;

const LABEL: Record<EventType, string> = {
  task: '任务触发',
  'task-missed': '任务超时',
  monitor: '监听触发',
  'monitor-failed': '监听失败',
  // 插件写进会话的（ADR-0030）：只有类型、没有插件名可写的地方写这个；知道插件名的一行字写「插件 {插件名} · …」（见 pluginLine）
  plugin: '插件事件',
  worker: 'worker 已结束',
  'worker-voided': 'worker 已作废',
  'worker-stopped': 'worker 已中止',
};

/** 这条消息是事件的话，它的类型 */
export const eventOf = (row: ApiMessage): EventType | undefined =>
  row.message.metadata?.event?.type;

type WorkerEvent = 'worker' | 'worker-voided' | 'worker-stopped';
const isWorker = (type: EventType | undefined): type is WorkerEvent =>
  type === 'worker' || type === 'worker-voided' || type === 'worker-stopped';

/** 点一下能展开正文的事件：监听查到的东西、查不到的原因，worker 的工作说明和结论（正文可能有几千个字，不放进悬停的说明）。
    任务触发、任务超时的正文只有一两句，照旧悬停看 */
export const hasFoldedBody = (type: EventType): boolean =>
  type === 'monitor' || type === 'monitor-failed' || isWorker(type);

/** 一句话里第一句 */
const firstOf = (text: string): string => text.split(/[。！？\n]/)[0].trim();

/** 插件写的事件的一行字：「插件 qa9 · 请提醒大家喝水」；不知道插件名时「插件事件 · …」；没有内容时只写前面那一段 */
function pluginLine(plugin: string | undefined, what: string): string {
  const head = plugin ? `插件 ${plugin}` : LABEL.plugin;
  return what ? `${head} · ${what}` : head;
}

/** worker 的事件的一行字：「worker 已结束 · 工作说明的第一句」，一批几个时是第一个的；没有工作说明（预览的开头一截里
    还没写到）时只写前面那一段 */
function workerLine(type: WorkerEvent, instructions: string | undefined): string {
  const what = instructions === undefined ? '' : firstOf(instructions);
  return what ? `${LABEL[type]} · ${what}` : LABEL[type];
}
/* worker 的事件正文里，每个 worker 一段，第二行是「工作说明：…」 */
const INSTRUCTIONS = /^工作说明：(.*)$/m;

/** 「此刻」里标出一个触发的任务：「任务触发 · 做什么」；监听任务按服务给的 event 写「监听触发 · …」「监听失败 · …」；
    后半句有生成的标题时写标题（插件的没有）；
    插件写的事件引起的回复写「插件 {插件名} · 正文第一句」（和时间线一致），服务没给插件名时写「插件事件 · …」；
    worker 做完、作废引起的写「worker 已结束 · 工作说明的第一句」（和时间线一致） */
export function liveTaskLine(t: Pick<LiveTask, 'action' | 'title' | 'event' | 'plugin'>): string {
  if (t.event === 'plugin') return pluginLine(t.plugin, firstOf(t.action));
  if (t.title) return `${LABEL[t.event ?? 'task']} · ${t.title}`;
  if (isWorker(t.event)) return workerLine(t.event, t.action);
  return `${LABEL[t.event ?? 'task']} · ${t.action}`;
}

/* 事件正文开头的前缀。数据库里以前写下的事件正文永远是旧的前缀（任务到点、监视到点、监视查不到），
   新写的是新的（任务触发、监听触发、监听失败），所以两套都认 */
const BODY_PREFIX = /^(任务到点|任务触发|任务超时|监视到点|监听触发|监视查不到|监听失败)[:：]\s*/;
/* 插件写的事件的正文开头：「来自插件 {插件名}：」。一行字里换成「插件 {插件名} · 」，和任务触发的写法一样 */
const PLUGIN_PREFIX = /^来自插件 (\S+?)[:：]\s*/;
/* 任务超时的正文在做什么后面跟一句括号里的说明，开头的写法旧的是「（本该」「（每」「（周期任务」，新的是「（原定」，同样两套都认 */
const MISSED_NOTE = /^（(本该|原定|每|周期任务)/;

/** 事件正文的第一句，开头的「任务触发：」换成「任务触发 · 」。任务已经不在了、预览里只有正文开头一截时用它。
    title 是事件说的任务、第一个 worker 的标题，有时后半句就写它。
    插件的：开头的「来自插件 qa9：」换成「插件 qa9 · 」；开头不是这个前缀的（不该出现）写「插件事件 · 第一句」。
    worker 的：第一行是写给模型看的，换成第一个 worker 的工作说明 */
export function firstSentence(type: EventType, body: string, title?: string): string {
  if (title && type !== 'plugin') return `${LABEL[type]} · ${title}`;
  if (isWorker(type)) return workerLine(type, INSTRUCTIONS.exec(body)?.[1]);
  const head = firstOf(body);
  if (type === 'plugin') {
    const m = PLUGIN_PREFIX.exec(head);
    return m ? pluginLine(m[1], head.slice(m[0].length)) : pluginLine(undefined, head);
  }
  let rest = head.replace(BODY_PREFIX, '');
  // 任务超时的正文在做什么后面跟一句括号里的说明（「（原定 11-15 09:00 触发，当时核心服务未运行）」「（每天 08:00；超时 3 次，……）」，
  // 没连上 Telegram 而错过的写「当时未连接到 Telegram」），
  // 预览、一行字只要做什么。预览只有开头一截时括号可能没写完，所以从这一句最后一个「（」起去掉，且只认说明开头的写法
  if (type === 'task-missed') {
    const i = rest.lastIndexOf('（');
    if (i > 0 && MISSED_NOTE.test(rest.slice(i))) rest = rest.slice(0, i);
  }
  return `${LABEL[type]} · ${rest}`;
}

/** 事件的一行字：任务触发是「任务触发 · 做什么」，任务超时周期的前面再加周期（一次性的没有）。做什么有标题时写标题。
    worker 的事件没有任务，标题单独给（workerTitle）。拼不出来用正文的第一句 */
export function eventLine(
  type: EventType,
  task: TaskBrief | undefined,
  body: string,
  workerTitle?: string,
): string {
  if (!task) return firstSentence(type, body, isWorker(type) ? workerTitle : undefined);
  const name = task.title ?? task.action;
  const what =
    type === 'task-missed' && task.scheduleText !== '一次性'
      ? `${task.scheduleText} ${name}`
      : name;
  return `${LABEL[type]} · ${what}`;
}

/** 时间线里事件的那一行字。消息自带的任务、worker 标题是取消息时的样子，之后生成出来的标题、改过的任务内容只随任务行、
    worker 行推来，不重推消息：面板手上有那一行就照它写，没有（结束很久了、记录清理掉了）才用消息自带的 */
export function rowEventLine(
  type: EventType,
  row: Pick<ApiMessage, 'task' | 'workerRef' | 'workerTitle'>,
  body: string,
  latest: {
    task: (id: number) => TaskBrief | undefined;
    workerTitle: (ref: string) => string | undefined;
  },
): string {
  const task = row.task && (latest.task(row.task.id) ?? row.task);
  const workerTitle = (row.workerRef && latest.workerTitle(row.workerRef)) || row.workerTitle;
  return eventLine(type, task, body, workerTitle);
}
