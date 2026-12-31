import { httpApi } from './api';
import { loginMaybeLost } from './guard';
import { applyAvatarEvent, loadAvatars } from './avatars';
import { applyImageDescription } from './viewer';
import { httpChatApi } from './chat-api';
import { db } from './db';
import { applyHello, applyLive, applyStatus, setGapHandler } from './live-feed';
import { setLink } from './link';
import { applySharingEvent, resyncSharing } from './memory-sharing';
import { applyMemoryEvent, applyMergeEnd, applyMergeStart, resyncMemories } from './memory';
import { applyPromptEvent, loadPrompts } from './prompts';
import { applyModelSourcesEvent, applySettingsEvent, loadSettings } from './settings';
import type { DataSource } from './source';
import {
  applyMessage,
  applyReset,
  applyResync,
  applyRow,
  applyTask,
  applyTasks,
  applyTasksError,
  applyToday,
  beginTodayRequest,
  bindApi,
  cancelTask,
  loadOlder,
  markRead,
  openConversation,
  refreshToday,
} from './sync';
import { putWorker } from './workers';
import { dateInZone } from '../lib/date-in-zone';
import type {
  AvatarEvent,
  ConversationRow,
  Hello,
  ImageDescriptionEvent,
  LiveEvent,
  MemoryEvent,
  MemoryMergeEndEvent,
  MemoryMergeStartEvent,
  MessageEvent,
  ModelSourcesStatus,
  PromptItem,
  ServerEvents,
  ServiceStatus,
  SettingsEvent,
  TaskRow,
  TodaySummary,
  WorkerRow,
} from '../../server/types';

/* 真实的数据源：连洛璃服务。
   - 连上 SSE（GET /api/events）；每次收到 hello（第一次连上、断线重连）就重新取会话列表、今天的汇总和任务（hello 里没有它们）：第一次整批放进去并发 data:reset，
     断线重连后合并（已经取到的消息和阅读位置留着，补取断线期间的新消息，见 sync.ts 的 applyResync）；
   - 之后的 conversation、message、today、task 事件增量放进 db，发部件在听的总线事件；
   - 设置、提示词另外取：每次收到 hello 取一次 GET /api/settings、GET /api/prompts（取不到只影响设置的分组，不算连不上，见 settings.ts、prompts.ts），settings 事件整份换掉各项，model-sources 事件换掉各来源的暂停状态，prompts 事件按 id 换掉一个提示词；
   - 头像（avatars.ts）：每次收到 hello 取一次 GET /api/avatars（取不到不影响别的），avatar 事件改那一份；会话的头像在会话那一行里；
   - 看图层（viewer.ts）：image-description 事件换掉开着的看图层里那张图的描述；
   - 记忆（ADR-0019）：会话行里的 memories 是条数，SSE 的 memory 事件只改条数；列表在弹出框开着时才取（memory.ts），收到 hello 时开着的重新取；
     合并记忆的 merge_start、merge_end 事件告知哪个会话在合并（memory.ts）；
   - hello 里的现场、status 与 live 事件交给 live-feed.ts：「此刻」、左上角的状态、助手的名字都从那里来；
   - SSE 断开时另外查一次登录（session.ts）：登录被撤掉了就回登录页，还登录着才照下面重连；
   - 连不上时（SSE 断了，或取数据失败）连接状态是 down，部件显示「与核心服务的连接中断」；EventSource 自己会重连，连上后自动恢复；
   - 今天的日期（核心服务的时区）变了就重新取今天的汇总。 */
const RETRY_MS = 3000;
const DAY_CHECK_MS = 30_000;
/** 「立即重连」：start() 里定义，停掉以后是 null */
let reconnectNow: (() => void) | null = null;

export const liveSource: DataSource = {
  kind: 'live',
  start() {
    bindApi(httpApi);
    setLink('loading');
    let es: EventSource | null = null;
    let stopped = false;
    let syncGen = 0;
    // 第一次取到数据以后，再连上（断线重连）就合并：已经取到的消息和阅读位置留着
    let synced = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;

    async function resync() {
      const gen = ++syncGen;
      clearTimeout(retry);
      // 取的期间推来了新的「今天」时，接口那份不要（见 sync.ts）
      const settleToday = beginTodayRequest();
      try {
        // 任务单独取、单独算成败：取任务失败（如服务版本旧、没有这个接口）不能让整个面板变成「连不上」
        const [list, today, tasks] = await Promise.all([
          httpApi.conversations(),
          httpApi.today(),
          httpApi.tasks().then(
            (r) => ({ tasks: r.tasks }),
            (e: unknown) => ({ error: e }),
          ),
        ]);
        if (stopped || gen !== syncGen) return;
        if (synced) applyResync(list.conversations, settleToday(today));
        else applyReset(list.conversations, settleToday(today));
        if ('tasks' in tasks) applyTasks(tasks.tasks);
        else applyTasksError(tasks.error);
        synced = true;
        setLink('ready');
      } catch {
        if (stopped || gen !== syncGen) return;
        setLink('down');
        retry = setTimeout(resync, RETRY_MS);
      }
    }

    function on<K extends keyof ServerEvents>(
      source: EventSource,
      name: K,
      handler: (data: ServerEvents[K]) => void,
    ) {
      source.addEventListener(name, (e) => {
        let data: ServerEvents[K];
        try {
          data = JSON.parse((e as globalThis.MessageEvent<string>).data) as ServerEvents[K];
        } catch {
          return;
        }
        handler(data);
      });
    }

    function connect() {
      if (stopped) return;
      const source = new EventSource('/api/events');
      es = source;
      // hello：服务的状态加现场。「此刻」和状态按现场重建，之后的 live 事件接着它的序号；会话列表、今天的汇总另外取
      on(source, 'hello', (h: Hello) => {
        applyHello(h);
        void resync();
        void loadSettings();
        void loadPrompts();
        void loadAvatars();
        resyncMemories();
        resyncSharing();
      });
      on(source, 'status', (st: ServiceStatus) => applyStatus(st));
      on(source, 'live', (ev: LiveEvent) => applyLive(ev));
      on(source, 'conversation', (row: ConversationRow) => applyRow(row));
      on(source, 'message', (ev: MessageEvent) => applyMessage(ev));
      on(source, 'today', (t: TodaySummary) => applyToday(t));
      on(source, 'task', (row: TaskRow) => applyTask(row));
      on(source, 'worker', (row: WorkerRow) => putWorker(row));
      on(source, 'settings', (ev: SettingsEvent) => applySettingsEvent(ev));
      on(source, 'model-sources', (ev: ModelSourcesStatus) => applyModelSourcesEvent(ev));
      on(source, 'prompts', (item: PromptItem) => applyPromptEvent(item));
      on(source, 'memory', (ev: MemoryEvent) =>
        applyMemoryEvent(ev.conversationId, ev.count, ev.shared),
      );
      on(source, 'memory_sharing', () => applySharingEvent());
      on(source, 'merge_start', (ev: MemoryMergeStartEvent) => applyMergeStart(ev));
      on(source, 'merge_end', (ev: MemoryMergeEndEvent) => applyMergeEnd(ev));
      on(source, 'avatar', (ev: AvatarEvent) => applyAvatarEvent(ev));
      on(source, 'image-description', (ev: ImageDescriptionEvent) => applyImageDescription(ev));
      source.addEventListener('error', () => {
        if (stopped || es !== source) return;
        // 断了：显示连不上。EventSource 会自己重连；被服务拒绝（状态码不对）时它不再重连，这里补一次
        syncGen++;
        clearTimeout(retry);
        setLink('down');
        // 也可能是登录被撤掉了（别处改了密码、退出了）：查一次，没登录了会话层会停掉数据源、回登录页；还登录着的照下面重连
        loginMaybeLost();
        if (source.readyState === EventSource.CLOSED) {
          source.close();
          reconnect = setTimeout(connect, RETRY_MS);
        }
      });
    }
    connect();
    // 「立即重连」：不等原来的间隔（EventSource 自己的、RETRY_MS 的），关掉现在这条、马上连一次；hello 到了会重新取数据，连上、没连上都经 setLink 告诉界面
    reconnectNow = () => {
      if (stopped) return;
      syncGen++;
      clearTimeout(retry);
      clearTimeout(reconnect);
      es?.close();
      connect();
    };
    // live 事件的序号接不上（理论上不会，服务积压太多会先断开）：重连，从新的现场重来
    setGapHandler(() => {
      es?.close();
      clearTimeout(reconnect);
      connect();
    });

    // 过了 0 点（核心服务的时区）今天的汇总换成新的一天：定时看一眼，页面回到前台时也看一眼
    const checkDay = () => {
      const t = db.today;
      if (stopped || !t || document.visibilityState !== 'visible') return;
      const now = dateInZone(t.timeZone, Date.now());
      if (now && now !== t.date) void refreshToday();
    };
    const dayTimer = setInterval(checkDay, DAY_CHECK_MS);
    document.addEventListener('visibilitychange', checkDay);
    return () => {
      stopped = true;
      reconnectNow = null;
      clearTimeout(retry);
      clearTimeout(reconnect);
      clearInterval(dayTimer);
      setGapHandler(null);
      document.removeEventListener('visibilitychange', checkDay);
      es?.close();
    };
  },
  reconnect: () => reconnectNow?.(),
  openConversation: (id) => void openConversation(id),
  loadOlder: (id, manual) => void loadOlder(id, manual),
  markRead,
  cancelTask,
  loadSettings: () => void loadSettings(),
  loadPrompts: () => void loadPrompts(),
  chat: httpChatApi,
};
