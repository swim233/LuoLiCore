import { pick, randi } from '@luoli/ui/util';
import { toast } from '@luoli/ui/overlay';
import {
  bot,
  nowLongScript,
  nextFilesScript,
  nextForwardScript,
  nextScript,
  PLAIN,
  SCRIPTS,
} from './bot';
import type { Script } from './bot';
import { resetMockLogs } from './mock-logs';
import { db } from '../model/db';
import { resetLogs } from '../model/logs';
import { resetLive } from '../model/live-feed';
import { status } from '../model/status';
import { bus } from '../model/bus';
import { setLink } from '../model/link';
import { prompts } from '../model/prompts';
import { reloadMemories } from '../model/memory';
import { settings } from '../model/settings';
import { getSource } from '../model/source';
import { refreshTasks } from '../model/sync';
import { resetMockChat, webTasksDue } from './mock-chat';
import { mockAvatar } from './mock-avatars';
import { mockLive, mockStatus } from './mock-live';
import { mockServer as server } from './mock-server';
import { mockSource } from './mock-source';
import { DEMO_ADDS } from './mock-memory';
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
  'c-fwd': { title: '转发与回复', kind: 'group', chat: '-1001288361777' },
  'c-files-tg': { title: '发送文件（群）', kind: 'group', chat: '-1001288361888' },
};
/** 演示里换头像的对象：读书会的平台会话编号，和一个换头像的次数 */
const BOOK_CHAT = '-1001288361001';
let avatarVariant = 0;
/** 取不到的头像地址：浏览器取到的不是图，加载失败 */
const BROKEN_AVATAR = '/api/files/avatar-missing.png';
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
      ? '连不上 Telegram：先点「bot 上线」'
      : 'Telegram 服务未启动：先点「启动 Telegram」',
  );
  return false;
}
function runScript(sc: Script, key?: string) {
  const id = convFor(sc.convId || key!);
  sc.msgs!.forEach(([u, t, marks]) => bot.post(id, u, t, { trigger: true, ...marks }));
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
/** 这个会话里 n 个进行中的定时任务（监听任务不算，它们触发写的是监听的事件）；不够的现建一分钟后到点的一次性任务（演示按钮总能用） */
function tasksFor(convId: string, n: number): number[] {
  const ids = server
    .activeTasks(convId)
    .filter((t) => !t.monitor)
    .map((t) => t.id);
  const c = server.conv(convId)!;
  const by = c.platform === 'web' ? { name: WEB_AUTHOR } : { id: UIDS[1001], name: PEOPLE[1001] };
  const who = c.platform === 'web' ? '我' : '大家'; // 网页会话是一个人在聊
  while (ids.length < n)
    ids.push(
      server.addTask({
        convId,
        action: [`提醒${who}喝水`, `提醒${who}站起来活动一下`, '说说今天的天气'][ids.length % 3],
        schedule: { kind: 'once', at: new Date(Date.now() + 60e3).toISOString() },
        by,
      }).id,
    );
  return ids.slice(0, n);
}
/** 这个会话里进行中的监听任务：ok 查得通的（处理方式是触发回复、不是自行决定），failing 查不到的，decide 处理方式是自行决定的 */
function monitorsFor(convId: string, which: 'ok' | 'failing' | 'decide'): number[] {
  return server
    .activeTasks(convId)
    .filter((t) => {
      if (!t.monitor) return false;
      if (which === 'decide') return t.monitor.description.mode === 'decide';
      return (
        t.monitor.description.mode !== 'decide' && !!t.monitor.failing === (which === 'failing')
      );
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
const NEW_GROUPS: [string, number, string][] = [
  ['摄影小组', 1001, '周末去植物园扫街，有人一起吗'],
  ['猫咪互助会', 1002, '我家猫今天学会开柜门了😂'],
  ['考研加油站', 1004, '今天背了 200 个单词，打卡'],
  ['吉他练习群', 1003, '终于把 F 和弦按响了！'],
  ['深夜食堂', 3001, '凌晨一点，谁还在煮面'],
];
let addN = 0;
/* 演示面板「新增会话」加出来的会话（「删掉会话」优先删它们） */
const demoAdded = new Set<string>();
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
  /* 等待合并停 20 秒：「此刻」里「等待合并」的小圆点一直在，看它的状态色用 */
  'trigger-hold'() {
    if (needOnline()) runScript({ ...nextScript('trigger'), wait: 20000 }, 'c-book');
  },
  tool() {
    if (needOnline()) runScript(nextScript('tool'));
  },
  /* 「此刻」里展开的思考和工具调用：长思考、同时两个工具、短思考、一次出错的调用、回复 */
  'now-long'() {
    if (needOnline()) runScript(nowLongScript());
  },
  'now-long-80'() {
    if (needOnline()) runScript(nowLongScript(80));
  },
  'now-long-200'() {
    if (needOnline()) runScript(nowLongScript(200));
  },
  /* 转发与回复：「转发与回复」群里转发的、回复的消息把洛璃叫来，「此刻」里看名字后面的标记 */
  forward() {
    if (needOnline()) runScript(nextForwardScript());
  },
  /* 发送文件：群里有人要文件，洛璃调发送文件的工具（「此刻」里先是调用中、再完成），会话里画成「未保存」的卡片 */
  files() {
    if (needOnline()) runScript(nextFilesScript());
  },
  error() {
    if (needOnline()) runScript(nextScript('error'));
  },
  retry() {
    if (needOnline()) runScript(nextScript('retry'));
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
    if (!bot.dueTasks(id, tasksFor(id, 1), nextScript('due')))
      toast(
        mockStatus.enabled
          ? '连不上 Telegram：只写了事件，没有回复'
          : 'Telegram 服务未启动：只写了事件，没有回复',
      );
  },
  /* 网页会话里任务到点：没有请求接这个流，网页会话的时间线看不到逐字的过程（「此刻」里看），输入框上方写「正在回复」 */
  'task-due-web'() {
    const id = webConv();
    webTasksDue(id, tasksFor(id, 1));
  },
  /* 回复中任务到点：当前回复发完后再回复一次，补的那次带任务 */
  'task-due-busy'() {
    if (!needOnline()) return;
    const id = convFor('c-book');
    runScript(nextScript('trigger'), 'c-book');
    setTimeout(() => {
      if (bot.online) bot.dueTasks(id, tasksFor(id, 1), nextScript('due'));
    }, 3600);
  },
  /* 同时到点两个：一次回复，「此刻」里两个任务都列出来 */
  'task-due-two'() {
    const id = convFor('c-star');
    if (!bot.dueTasks(id, tasksFor(id, 2), nextScript('due')))
      toast('连不上 Telegram：只写了事件，没有回复');
  },
  /* 监听任务到点（读书会的「上海天气预警」）：事件正文是查到的预警条目 → 等待合并 → 带任务的回复，「此刻」里标出「监听触发 · 做什么」 */
  'monitor-due'() {
    const id = convFor('c-book');
    const [tid] = monitorsFor(id, 'ok');
    if (tid === undefined) return toast('读书会里没有正常执行的监听任务：切到「正常」数据');
    if (!bot.dueTasks(id, [tid], nextScript('due'), 'monitor'))
      toast('连不上 Telegram：只写了事件，没有回复');
  },
  /* 自行决定的监听任务到点（读书会的「留意上海的天气预警」）：事件正文多一行说明 → 等待合并 → 带任务的回复；
     洛璃判断不值得说（只回标记）时「此刻」里结束的状态写「未回复」，徽记不闪、直接回弯月；值得说时和普通的监听触发一样 */
  'decide-silent'() {
    const id = convFor('c-book');
    const [tid] = monitorsFor(id, 'decide');
    if (tid === undefined) return toast('读书会里没有自行决定的监听任务：切到「正常」数据');
    if (!bot.dueTasks(id, [tid], nextScript('due'), 'monitor', 'silent'))
      toast('连不上 Telegram：只写了事件，没有回复');
  },
  'decide-reply'() {
    const id = convFor('c-book');
    const [tid] = monitorsFor(id, 'decide');
    if (tid === undefined) return toast('读书会里没有自行决定的监听任务：切到「正常」数据');
    if (!bot.dueTasks(id, [tid], nextScript('due'), 'monitor', 'reply'))
      toast('连不上 Telegram：只写了事件，没有回复');
  },
  /* 监听满 6 小时还查不到（读书会的「北京天气预警」）：会话里说一次，「此刻」里标出「监听失败 · 做什么」 */
  'monitor-failed'() {
    const id = convFor('c-book');
    const [tid] = monitorsFor(id, 'failing');
    if (tid === undefined) return toast('读书会里没有执行失败的监听任务：切到「正常」数据');
    if (!bot.dueTasks(id, [tid], nextScript('due'), 'monitor-failed'))
      toast('连不上 Telegram：只写了事件，没有回复');
  },
  /* 取任务失败：404（服务版本旧，没有这个接口）→ 500 → 恢复。只有任务部件、全屏会话头部的任务数受影响，其余照常 */
  'task-fail'() {
    const f = server.tasksFail;
    server.tasksFail = f === null ? 404 : f === 404 ? 500 : null;
    toast(server.tasksFail ? `取任务失败：${server.tasksFail}` : '取任务恢复正常');
    void refreshTasks();
  },
  /* 取消任务失败：开着时「取消任务」的请求报错（HTTP 500），用来看按钮上面写原因的样子；再点一下关掉 */
  'cancel-fail'() {
    server.cancelFail = !server.cancelFail;
    devUi.set({ cancelFail: server.cancelFail });
    toast(server.cancelFail ? '取消任务会失败' : '取消任务恢复正常');
  },
  /* 头像：对象是读书会（群的头像：会话的列表行、数据统计的排行、任务和「此刻」的左栏）和小明（发言人的头像：时间线里的气泡）。
     换头像：两个一起换成另一张（形状和颜色都变）；去掉头像：两个都没了，退回首字；地址取不到：两个都指向一个取不到的地址，图加载失败退回首字。
     和真实的服务一样，每次推 avatar 事件，对得上会话的再推那个会话的整行 */
  'avatar-change'() {
    avatarVariant++;
    server.setAvatar('telegram', BOOK_CHAT, mockAvatar('book', avatarVariant));
    server.setAvatar('telegram', UIDS[1001], mockAvatar('sun', avatarVariant));
    toast('换了读书会和小明的头像');
  },
  'avatar-clear'() {
    server.setAvatar('telegram', BOOK_CHAT);
    server.setAvatar('telegram', UIDS[1001]);
    toast('去掉了读书会和小明的头像');
  },
  'avatar-broken'() {
    server.setAvatar('telegram', BOOK_CHAT, BROKEN_AVATAR);
    server.setAvatar('telegram', UIDS[1001], BROKEN_AVATAR);
    toast('读书会和小明的头像地址取不到了');
  },
  /* 任务超时：服务停着时错过的，只有事件消息和 task 事件，不回复 */
  'task-missed'() {
    const id = convFor('c-star');
    const [tid] = tasksFor(id, 1);
    server.fireTask(tid, 'task-missed');
    toast('任务超时：写了事件，没有回复');
  },
  online() {
    if (!mockStatus.enabled) {
      toast('Telegram 服务未启动：先点「启动 Telegram」');
      return;
    }
    bot.setOnline(!mockStatus.connected);
    toast(mockStatus.connected ? '连上 Telegram 了' : '连不上 Telegram 了：进行中的回复不受影响');
  },
  /* 没启动 Telegram 前端（没设 token）：徽记显示「空闲」；进行中的 Telegram 回复中止 */
  tg() {
    const on = !mockStatus.enabled;
    if (!on) bot.abortAll();
    mockStatus.setEnabled(on);
    toast(on ? '启动了 Telegram' : 'Telegram 服务未启动');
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
  /* 别的标签页改了一项设置：推 settings 事件 */
  'settings-external'() {
    server.externalSettings();
    toast('另一页改了「最多步数」');
  },
  'model-external'() {
    server.externalModel();
    toast('另一页把「模型」改成了 demo-chat-other');
  },
  'tool-external'() {
    server.externalTool();
    toast('另一页拨了「在线搜索」的开关');
  },
  'cred-external'() {
    server.externalCred();
    toast('另一页改了和风天气的「凭据 ID」');
  },
  'param-external'() {
    server.externalParam();
    toast('另一页改了在线搜索的「结果条数」');
  },
  'prompt-external'() {
    server.externalPrompt();
    toast('另一页保存了「摘要指令」');
  },
  /* 记忆（ADR-0019）：洛璃改了当前会话的记忆，开着的弹出框跟着变（推 memory 事件、重新取）；当前会话是会话部件里选中的那个，没有就读书会 */
  'memory-add'() {
    const id = memoryConv();
    const m = server.memoryMock.assistantAdd(id, DEMO_ADDS[memoryAdds++ % DEMO_ADDS.length]!);
    toast(m ? `洛璃新增了记忆 #${m.ref}` : '没有新增：已满、内容重复或没有这个会话');
  },
  'memory-delete'() {
    const m = server.memoryMock.assistantDelete(memoryConv());
    toast(m ? `洛璃删除了记忆 #${m.ref}` : '没有记忆可删');
  },
  'memory-update'() {
    const id = memoryConv();
    const first = server.memoryMock.list(id)[0];
    const m = first
      ? server.memoryMock.assistantUpdate(
          id,
          `${first.content.replace(/（洛璃补充）$/, '')}（洛璃补充）`,
        )
      : null;
    toast(m ? `洛璃更新了记忆 #${m.ref}` : '没有记忆可更新');
  },
  'memory-fail'() {
    server.memoryMock.failNext = true;
    toast('下一次记忆操作会出错一次');
  },
  'memory-fill'() {
    server.memoryMock.fill(memoryConv());
    toast('已加到满 100 条');
  },
  /* 定时合并（04:00 那次）：对当前会话合并一次，不经面板（事件里 by 是 schedule）；等几秒（期间面板的「立即合并」写「合并中…」、
     点不了），做完面板不出提示条，只有按钮恢复、列表刷新。这个会话已在合并时没有动作，说一声 */
  'memory-merge'() {
    if (!server.scheduleMerge(memoryConv())) toast('这个会话已在合并');
  },
  /* 模拟刷新页面：页面这边记的合并状态（正在合并、是我点的）忘掉，列表重新取；模拟的核心服务（在浏览器里）不动，合并照样在跑。
     真的刷新要靠列表里的「正在合并」认出还在合并的会话，结束时不出提示条 */
  'memory-refresh'() {
    reloadMemories(true);
    toast('已忘掉页面这边记的合并状态');
  },
  'conv-add'() {
    if (!needOnline()) return;
    const n = randi(1, 2);
    for (let i = 0; i < n; i++) {
      const [base, u, t] = NEW_GROUPS[addN % NEW_GROUPS.length];
      const round = Math.floor(addN / NEW_GROUPS.length);
      addN++;
      let id = '';
      server.batch(() => {
        id = server.addConv({
          platform: 'telegram',
          kind: 'group',
          title: round ? `${base} ${round + 1}` : base,
          chatId: String(-1001288390000 - addN),
        }).id;
        server.addSeg(id, 'first', Date.now(), null);
      });
      demoAdded.add(id);
      setTimeout(
        () => {
          if (server.has(id)) bot.post(id, u, t);
        },
        260 + i * 320,
      );
    }
  },
  'conv-del'() {
    let victims = db.conversations.filter((c) => demoAdded.has(c.id)).slice(-2);
    if (!victims.length)
      victims = db
        .sorted()
        .filter((c) => c.platform !== 'web')
        .slice(-2);
    if (!victims.length) {
      toast('没有可以删的会话了');
      return;
    }
    for (const c of victims) {
      if (bot.runs.has(c.id)) bot.abort(c.id);
      server.removeConv(c.id); // 模拟服务通知客户端：会话没了
    }
    toast('删掉了' + victims.map((c) => '「' + c.title + '」').join(''));
  },
};
/* 今天的汇总换数据档位：固定的每小时回复数和「现在是几点几分」一起换（汇总推出去以后卡片、全屏跟着变），之后模拟的回复再触发时档位不变 */
export function setTodayPreset(p: TodayPreset) {
  devUi.set({ today: p });
  devClock.now = presetNow(p);
  server.pushToday();
}
/* 与核心服务的连接（演示控制）：ok 正常；down 中断，点「立即重连」还是断着；back 中断，但「立即重连」能连上；
   never 刚打开就连不上：手上什么数据都没有（会话、数据统计、任务、设置都没取到过），各处写「读取失败」，
   选「中断（服务已恢复）」点顶栏的「立即重连」、或选「正常」，数据才一次到位 */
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
  /* 从清掉旧的现场到按新数据重连这一段，状态汇总的变化都算按现场补发的：「此刻」卡片不为它们放换字和星尘（status.asReplay） */
  status.asReplay(() => {
    resetLive();
    loadData(kind);
    mockLive.lastReply = server.lastAssistant();
    resetChatState();
    resetSessState();
    resetTimelineState();
    resetNowState();
    mockSource.resync();
  });
  toast(
    {
      empty: '切换成空数据',
      normal: '切换成正常的数据',
      big: '切换成大量数据：30 个会话、长消息',
      noweb: '切换成没有网页对话的数据',
    }[kind],
  );
}
