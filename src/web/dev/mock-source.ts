import type { DataSource } from '../model/source';
import { applyAvatarEvent, loadAvatars } from '../model/avatars';
import { applyHello } from '../model/live-feed';
import { applyMemoryEvent, applyMergeEnd, applyMergeStart, resyncMemories } from '../model/memory';
import { applyPromptEvent, loadPrompts, restorePromptText, savePromptText } from '../model/prompts';
import {
  applySettingsEvent,
  loadSettings,
  probeSettings,
  saveSettings,
  testSettings,
} from '../model/settings';
import { setLink } from '../model/link';
import { applyImageDescription } from '../model/viewer';
import { status } from '../model/status';
import {
  applyMessage,
  applyRemoved,
  applyReset,
  applyRow,
  applyTask,
  applyTasks,
  applyTasksError,
  applyToday,
  bindApi,
  cancelTask,
  loadOlder,
  markRead,
  openConversation,
} from '../model/sync';
import { devUi } from './demo-state';
import { mockChatApi } from './mock-chat';
import { mockLive, mockStatus } from './mock-live';
import { mockServer as server } from './mock-server';
import { loadData } from './seed';

/* 模拟数据源：开发模式用。数据在模拟服务里（mock-server.ts，结构和洛璃服务的接口一样），
   模拟 bot（bot.ts）的定时脚本往里写，它像真实的服务那样把变化推给客户端；
   取消息、翻页、标记已读走和正式构建同一份代码（sync.ts），只是接口换成模拟服务。
   网页对话的接口也在浏览器里模拟（mock-chat.ts）。 */
export const mockSource: DataSource & { resync(): void } = {
  kind: 'mock',
  start() {
    bindApi(server);
    server.hooks = {
      conversation: applyRow,
      message: applyMessage,
      today: applyToday,
      task: applyTask,
      removed: applyRemoved,
      settings: applySettingsEvent,
      prompts: applyPromptEvent,
      memory: (ev) => applyMemoryEvent(ev.conversationId, ev.count),
      mergeStart: applyMergeStart,
      mergeEnd: applyMergeEnd,
      avatar: applyAvatarEvent,
      imageDescription: applyImageDescription,
    };
    loadData('normal');
    mockLive.lastReply = server.lastAssistant();
    mockSource.resync();
    return () => {
      server.hooks = null;
    };
  },
  /** 模拟服务的数据整批交给客户端（启动、切换数据档位）；「此刻」按现场重建，和真实的服务连上时一样 */
  resync() {
    devUi.set({ neverLoaded: false });
    status.asReplay(() => {
      applyHello(mockStatus.hello());
      applyReset(server.rows(), server.todayNow());
    });
    const err = server.tasksError();
    if (err) applyTasksError(err);
    else applyTasks(server.taskRows());
    void loadSettings();
    void loadPrompts();
    void loadAvatars();
    resyncMemories();
  },
  /** 「立即重连」：模拟的核心服务在（演示控制里选的）就连上，不在就还是断着；和真实的一样隔一会儿才有结果 */
  reconnect() {
    setTimeout(() => {
      const up = devUi.get().serverUp;
      // 刚打开就连不上的：连上了数据才一次到位
      if (up && devUi.get().neverLoaded) mockSource.resync();
      setLink(up ? 'ready' : 'down');
    }, 400);
  },
  openConversation: (id) => void openConversation(id),
  loadOlder: (id, manual) => void loadOlder(id, manual),
  markRead,
  cancelTask,
  loadSettings: () => void loadSettings(),
  saveSettings,
  testSettings,
  probeSettings,
  loadPrompts: () => void loadPrompts(),
  savePrompt: savePromptText,
  restorePrompt: restorePromptText,
  // 网页对话：在浏览器里模拟洛璃服务的对话接口（mock-chat.ts），和正式构建走同一份界面代码
  chat: mockChatApi,
};
