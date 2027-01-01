import { pick, randi } from '@luoli/ui/util';
import { toast } from '@luoli/ui/overlay';
import { bot, nextScript, PLAIN, SCRIPTS } from './bot';
import type { Script } from './bot';
import { NOW_LONG } from './now-long';
import { resetMockLogs } from './mock-logs';
import { db } from '../model/db';
import { resetLogs } from '../model/logs';
import { resetLive } from '../model/live-feed';
import { bus } from '../model/bus';
import { setLink } from '../model/link';
import { prompts } from '../model/prompts';
import { settings } from '../model/settings';
import { getSource } from '../model/source';
import { resetMockChat, webTasksDue } from './mock-chat';
import { mockLive, mockStatus } from './mock-live';
import { mockServer as server } from './mock-server';
import { mockSource } from './mock-source';
import { DEMO_ADDS } from './mock-memory';
import { sharingKey } from './mock-sharing';
import { PEOPLE, UIDS, imgPart, loadData } from './seed';
import { WEB_AUTHOR, devUi } from './demo-state';
import type { Dataset } from './demo-state';
import { presetNow } from './today-preset';
import type { TodayPreset } from './today-preset';
import { devClock } from '../lib/dev-slot';
import { resetChatState } from '../widgets/chat/chatState';
import { currentConv, resetSessState } from '../widgets/sessions/sessionsState';
import { resetTimelineState } from '../widgets/sessions/timeline-state';
import { resetNowState } from '../widgets/now/nowState';

/* 演示控制的动作：用模拟事件检验自适应和动画 */
const CONV_KEYS: Record<string, { title: string; kind: 'group' | 'private'; chat: string }> = {
  'c-book': { title: '读书会', kind: 'group', chat: '-1001288361001' },
  'c-star': { title: '星空观测站', kind: 'group', chat: '-1001288362002' },
  'c-ball': { title: '周末打球', kind: 'group', chat: '-1001288363003' },
  'c-dm': { title: '与 小雨 的私聊', kind: 'private', chat: '50001002' },
};
/* 找到剧本要用的会话；数据里没有时（空数据、被删掉了），群里第一条消息到来，会话随之出现 */
function convFor(key: string) {
  if (server.has(key)) return key;
  const k = CONV_KEYS[key];
  const found = server.all().find((c) => c.title === k.title && c.kind === k.kind);
  if (found) return found.id;
  server.batch(() => {
    server.addConv({
      platform: 'telegram',
      kind: k.kind,
      title: k.title,
      chatId: k.chat,
      id: key,
    });
    server.addSeg(key, 'first', Date.now(), null);
  });
  return key;
}
function needOnline() {
  if (bot.online) return true;
  toast(
    mockStatus.enabled
      ? '无法连接 Telegram：先将「Telegram」切换为「已连接」'
      : 'Telegram 服务未启动：先将「Telegram」切换为「已连接」',
  );
  return false;
}
function runScript(sc: Script, key?: string) {
  const id = convFor(sc.convId || key!);
  sc.msgs!.forEach(([u, t]) => bot.post(id, u, t, { trigger: true }));
  bot.trigger(id, sc);
  return id;
}
/* ---------- 记忆（演示） ---------- */
/** 演示按钮改的是哪个会话的记忆：会话部件里选中的那个（在模拟服务里的），没有就读书会 */
function memoryConv() {
  const cur = currentConv();
  return cur && server.has(cur) ? cur : 'c-book';
}
let memoryAdds = 0;

/* ---------- 任务（演示） ---------- */
/** 网页会话：会话部件里正开着的那个（在那里看得到变化；开着的不是网页会话就不用），没有就用数据里第一个，再没有就建一个 */
function webConv() {
  const cur = currentConv();
  if (cur && server.has(cur) && server.conv(cur)?.platform === 'web') return cur;
  const found = server.all().find((c) => c.platform === 'web');
  if (found) return found.id;
  let id = '';
  server.batch(() => {
    id = server.addConv({ platform: 'web', kind: 'web', title: '任务演示' }).id;
    server.addSeg(id, 'first', Date.now(), null);
  });
  return id;
}
/** 这个会话里的一个进行中的定时任务（监听任务不算，它们触发写的是监听的事件）；没有的现建一分钟后到点的一次性任务（演示按钮总能用） */
function taskFor(convId: string): number {
  const found = server.activeTasks(convId).find((t) => !t.monitor);
  if (found) return found.id;
  const c = server.conv(convId)!;
  const by = c.platform === 'web' ? { name: WEB_AUTHOR } : { id: UIDS[1001], name: PEOPLE[1001] };
  const who = c.platform === 'web' ? '我' : '大家'; // 网页会话是一个人在聊
  return server.addTask({
    convId,
    action: `提醒${who}喝水`,
    schedule: { kind: 'once', at: new Date(Date.now() + 60e3).toISOString() },
    by,
  }).id;
}
/** 这个会话里进行中的监听任务：ok 查得通的（处理方式是触发回复、不是自行决定），decide 处理方式是自行决定的 */
function monitorsFor(convId: string, which: 'ok' | 'decide'): number[] {
  return server
    .activeTasks(convId)
    .filter((t) => {
      if (!t.monitor) return false;
      if (which === 'decide') return t.monitor.description.mode === 'decide';
      return t.monitor.description.mode !== 'decide' && !t.monitor.failing;
    })
    .map((t) => t.id);
}
const NEW_TASKS: {
  key: string;
  action: string;
  schedule: () => Parameters<typeof server.addTask>[0]['schedule'];
}[] = [
  {
    key: 'c-book',
    action: '提醒大家周五交读书笔记',
    schedule: () => ({ kind: 'weekly', weekday: 5, time: '18:00' }),
  },
  {
    key: 'web',
    action: '提醒我下午站起来活动一下',
    schedule: () => ({ kind: 'once', at: new Date(Date.now() + 3 * 3600e3).toISOString() }),
  },
  { key: 'c-star', action: '说说明早的云量', schedule: () => ({ kind: 'daily', time: '07:45' }) },
  {
    key: 'c-dm',
    action: '提醒小雨周日晚上整理房间',
    schedule: () => ({ kind: 'weekly', weekday: 7, time: '20:30' }),
  },
];
let newTaskN = 0;
/** Telegram 的三种状态（演示面板里的开关）：已连接、启动了但连不上、没启动 */
export function setTelegram(mode: 'on' | 'offline' | 'off') {
  if (mode === 'off') {
    if (mockStatus.enabled) {
      bot.abortAll();
      mockStatus.setEnabled(false);
    }
    return;
  }
  if (!mockStatus.enabled) mockStatus.setEnabled(true);
  bot.setOnline(mode === 'on');
}

export const ACTIONS: Record<string, () => void> = {
  /* 把正开着的会话（没有就是「移出上下文」群）的最后一条移出上下文，再点恢复 */
  'gone-toggle'() {
    const cur = currentConv();
    const id = cur && server.has(cur) ? cur : 'c-gone';
    const gone = server.toggleDismissed(id);
    if (gone === undefined) toast('没有可移出的消息：切到「正常」数据');
  },
  plain() {
    if (!needOnline()) return;
    const key = pick(['c-book', 'c-star', 'c-ball']);
    const id = convFor(key);
    const [u, t, img] = pick(PLAIN[key]);
    bot.post(id, u, t, { image: img ? imgPart(randi(0, 360), randi(0, 360), '照片.jpg') : null });
  },
  trigger() {
    if (needOnline()) runScript(nextScript('trigger'), 'c-book');
  },
  /* 等待合并停 20 秒：「此刻」里「等待合并」的小圆点一直在，看它的颜色用 */
  'trigger-hold'() {
    if (needOnline()) runScript({ ...nextScript('trigger'), wait: 20000 }, 'c-book');
  },
  tool() {
    if (needOnline()) runScript(nextScript('tool'));
  },
  /* 「此刻」里展开的思考和工具调用：长思考、同时两个工具、短思考、一次出错的调用、回复 */
  'now-long'() {
    if (needOnline()) runScript(NOW_LONG);
  },
  error() {
    if (needOnline()) runScript(nextScript('error'));
  },
  retry() {
    if (needOnline()) runScript(nextScript('retry'));
  },
  'switch-source'() {
    if (needOnline()) runScript({ ...nextScript('trigger'), switchSource: true }, 'c-book');
  },
  /* 第一个来源连着两次拒收这个会话，写完回复以后压缩：时间线末尾多一条分隔线 */
  'compress-refused'() {
    const cur = currentConv();
    const id = cur && server.has(cur) ? cur : convFor('c-book');
    // 占掉一个序号：真的总有一次回复隔在两段之间，这里没有，不占的话两段的起点一样
    server.reserve(id);
    server.addSeg(
      id,
      'content-filter',
      Date.now(),
      '本月共读《献给阿尔吉侬的花束》，每周读到第 5 章左右，周日晚上讨论。书虫提议下次线下聚会，时间待定。',
    );
    toast(`「${server.conv(id)!.title}」末尾多了一条分隔线`);
  },
  two() {
    if (!needOnline()) return;
    runScript(nextScript('trigger'), 'c-book');
    setTimeout(() => {
      if (bot.online) runScript(SCRIPTS.tool[0]);
    }, 450);
  },
  /* 新建任务：模拟洛璃用 create_task 建了一个，服务推 task 事件，任务部件里立刻出现 */
  'task-new'() {
    const t = NEW_TASKS[newTaskN++ % NEW_TASKS.length];
    const id = t.key === 'web' ? webConv() : convFor(t.key);
    const c = server.conv(id)!;
    server.addTask({
      convId: id,
      action: t.action,
      schedule: t.schedule(),
      by: c.platform === 'web' ? { name: WEB_AUTHOR } : { id: UIDS[1001], name: PEOPLE[1001] },
    });
    toast(`新建任务：${t.action}`);
  },
  /* 群里任务到点：先写事件消息，再像有人触发那样等待合并，开始时带着任务 */
  'task-due'() {
    const id = convFor('c-book');
    if (!bot.dueTasks(id, [taskFor(id)], nextScript('due')))
      toast(
        mockStatus.enabled
          ? '无法连接 Telegram：只写了事件，没有回复'
          : 'Telegram 服务未启动：只写了事件，没有回复',
      );
  },
  /* 网页会话里任务到点：没有请求接这个流，网页会话的时间线看不到逐字的过程（「此刻」里看），输入框上方写「正在回复」 */
  'task-due-web'() {
    const id = webConv();
    webTasksDue(id, [taskFor(id)]);
  },
  /* 监听任务到点（读书会的「上海天气预警」）：事件正文是查到的预警条目 → 等待合并 → 带任务的回复，「此刻」里标出「监听触发 · 做什么」 */
  'monitor-due'() {
    const id = convFor('c-book');
    const [tid] = monitorsFor(id, 'ok');
    if (tid === undefined) return toast('读书会里没有正常执行的监听任务：切到「正常」数据');
    if (!bot.dueTasks(id, [tid], nextScript('due'), 'monitor'))
      toast('无法连接 Telegram：只写了事件，没有回复');
  },
  /* 自行决定的监听任务到点（读书会的「留意上海的天气预警」）：事件正文多一行说明 → 等待合并 → 带任务的回复；
     洛璃判断不值得说（只回标记）：「此刻」里结束的状态写「未回复」，徽记不闪、直接回弯月 */
  'decide-silent'() {
    const id = convFor('c-book');
    const [tid] = monitorsFor(id, 'decide');
    if (tid === undefined) return toast('读书会里没有自行决定的监听任务：切到「正常」数据');
    if (!bot.dueTasks(id, [tid], nextScript('due'), 'monitor'))
      toast('无法连接 Telegram：只写了事件，没有回复');
  },
  /* 断线重连：断开几秒，期间服务照常推进，重连后按现场重建「此刻」（不丢不重） */
  reconnect() {
    mockLive.connected = false;
    toast('断开了 SSE，3 秒后重连');
    setTimeout(() => {
      mockLive.connected = true;
      mockSource.resync();
    }, 3000);
  },
  /* 别的标签页改了模型：推 settings 事件 */
  'model-external'() {
    server.externalModel();
    toast('另一页把「模型」改成了 demo-chat-other');
  },
  /* 记忆（ADR-0019）：洛璃改了当前会话的记忆，开着的资料跟着变（推 memory 事件、重新取）；当前会话是会话部件里选中的那个，没有就读书会 */
  'memory-add'() {
    const id = memoryConv();
    const m = server.memoryMock.assistantAdd(
      sharingKey(id),
      DEMO_ADDS[memoryAdds++ % DEMO_ADDS.length]!,
    );
    toast(m ? `洛璃新增了记忆 #${m.ref}` : '没有新增：已满、内容重复或没有这个会话');
  },
  'memory-fill'() {
    server.memoryMock.fill(sharingKey(memoryConv()));
    toast('已加到满 100 条');
  },
};
/* 今天的汇总换数据档位：固定的每小时回复数和「现在是几点几分」一起换（汇总推出去以后卡片、整页跟着变），之后模拟的回复再触发时档位不变 */
export function setTodayPreset(p: TodayPreset) {
  devUi.set({ today: p });
  devClock.now = presetNow(p);
  server.pushToday();
}
/* 与核心服务的连接（演示控制）：ok 正常；down 中断，点「立即重连」还是断着；back 中断，但「立即重连」能连上；
   never 刚打开就连不上：手上什么数据都没有（会话、数据统计、任务、设置都没取到过），各处写「读取失败」，
   选「中断（服务已恢复）」点左上角的「立即重连」、或选「正常」，数据才一次到位 */
export type Connection = 'ok' | 'down' | 'back' | 'never';
export function setConnection(v: Connection) {
  if (v === 'never') {
    devUi.set({ serverUp: false, neverLoaded: true });
    db.reset();
    bus.emit('data:reset', {});
    bus.emit('today:update');
    bus.emit('tasks:update');
    const failed = { load: 'error' as const, loadError: '与核心服务的连接中断' };
    settings.set({ ...failed, items: {} });
    prompts.set({ ...failed, items: [] });
    setLink('down');
    return;
  }
  devUi.set({ serverUp: v !== 'down' });
  if (v === 'ok' && devUi.get().neverLoaded) mockSource.resync();
  setLink(v === 'ok' ? 'ready' : 'down');
  if (v === 'ok') {
    getSource().loadSettings();
    getSource().loadPrompts();
  }
}
export function setData(kind: Dataset) {
  resetMockLogs();
  resetLogs();
  bot.reset();
  resetMockChat();
  mockLive.clear();
  mockLive.connected = true;
  mockStatus.reset();
  resetLive();
  loadData(kind);
  mockLive.lastReply = server.lastAssistant();
  resetChatState();
  resetSessState();
  resetTimelineState();
  resetNowState();
  mockSource.resync();
  toast(
    {
      empty: '切换成空数据',
      normal: '切换成正常的数据',
      big: '切换成大量数据：30 个会话、长消息',
      noweb: '切换成没有网页对话的数据',
    }[kind],
  );
}
