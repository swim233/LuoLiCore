import { fpsMeter } from './lib/fps';
import { motionOn } from '@luoli/ui/motion';
import { prefs } from './lib/prefs';
import { installDraftGuard } from './model/drafts';
import { setLeaveView } from './model/session';
import { status } from './model/status';
import { NOW_DEF } from './widgets/now/Now';
import { SESSIONS_DEF } from './widgets/sessions/Sessions';
import { SETTINGS_DEF } from './widgets/settings/Settings';
import { TASKS_DEF } from './widgets/tasks/Tasks';
import { STATS_DEF } from './widgets/stats/Stats';
import { desk, registerWidget } from './state/desk';
import { closeFull, toggleInfo } from './state/actions';
import { leavePanel } from './state/leave';
import { installBubbleFrame, installPicMotion, refreshPicMotion } from '@luoli/ui/chat';
import { installRepeatGuard } from '@luoli/ui/controls';
import { installWheel } from '@luoli/ui/scroll';
import { installMorph, morphStore, motionBusy } from './shell/morph';
import { chatEscAbort } from './widgets/chat/chatEsc';
import { escHooks } from './lib/dev-slot';
import { LAYERS } from './lib/layers';
import { SEARCH_ID, clearSearch } from './widgets/sessions/list-filter';

/* 启动：部件注册、全局的键盘与窗口事件。数据源不在这里启动：登录着才启动（session.ts 的 initSession、enterPanel） */
export function boot() {
  {
    const r = document.documentElement;
    r.classList.toggle('motion', motionOn());
    r.classList.toggle('still', !motionOn());
  }
  fpsMeter.set(prefs.get().fps);
  registerWidget(NOW_DEF);
  registerWidget(SESSIONS_DEF);
  registerWidget(SETTINGS_DEF);
  registerWidget(STATS_DEF);
  registerWidget(TASKS_DEF);
  /* 退出登录、登录被撤掉时，会话层回登录页之前先收起面板上开着的东西 */
  setLeaveView(leavePanel);
  installMorph();
  /* 设置里有没生效的草稿（接口四项、提示词的编辑）时，刷新或关页面前浏览器问一次 */
  installDraftGuard();
  /* 按住回车只算一次 */
  installRepeatGuard();
  /* 滚轮缓动：形变期间不接管（motionBusy 是外壳的判断） */
  installWheel({ busy: motionBusy });
  /* 气泡外框的补间（库的聊天气泡）也一样：形变期间不补间 */
  installBubbleFrame({ busy: motionBusy });
  /* 动态、视频贴纸：形变途中停；整页开着时，被盖在下面的也停 */
  installPicMotion({
    held: (el) => motionBusy() || (!!desk.get().full && !!el.closest('#desk')),
  });
  morphStore.subscribe(refreshPicMotion);
  desk.subscribe(refreshPicMotion);
  /* 输入法组词中的 Esc 是取消拼音、回车是上屏，面板一概不处理。在 document 的捕获阶段截住：React 的处理都挂在它下面，各处输入框和
     下面全局的 Esc 都收不到。不 preventDefault，免得连输入法的取消、上屏也拦掉 */
  document.addEventListener(
    'keydown',
    (e) => {
      if ((e.key === 'Escape' || e.key === 'Enter') && (e.isComposing || e.keyCode === 229))
        e.stopPropagation();
    },
    true,
  );
  /* Esc：⓪ 气泡里放大播放着视频（库的 .ll-f-theater）、上面还有别的一层（LAYERS，它们多半自己就拦下了，焦点不在里面时才走到这里）→ 这一次 Esc 只收起它们，这里什么都不做；
     ① 对话正在生成且对话是当前操作的地方 → 中止；② 额外的处理（开发模式：演示面板开着且焦点在里面 → 收起）；③ 开着整页 → 收回；④ 右列是会话的资料 → 换回卡片；⑤ 左列的搜索框里有字 → 清空（焦点在左列里时这一条最先，见 shell/Shell.tsx）。
     ⓪ 的收起是库做的：焦点在放大的那块里时它自己处理按键，焦点在别处（点了页面别处）时是浏览器的「关闭请求」（CloseWatcher）收起它；
     不看一眼的话，同一个 Esc 会同时收起放大、又收回整页或中止回复 */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.querySelector('.ll-f-theater')) return;
    if (document.querySelector(LAYERS)) return;
    if (chatEscAbort()) {
      e.preventDefault();
      return;
    }
    if (escHooks.some((h) => h(e))) return;
    const { full, info } = desk.get();
    if (full) void closeFull();
    else if (info) toggleInfo(false);
    else clearSearch();
  });
  /* 按「/」跳到左列的搜索框。正在别处打字、浮层开着、左列压在下面点不到时不抢 */
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.defaultPrevented) return;
    const at = e.target as HTMLElement;
    if (
      at.isContentEditable ||
      at.closest?.('input, textarea, select, [role="menu"], [role="listbox"]')
    )
      return;
    if (document.querySelector(`${LAYERS}, .ll-f-theater`)) return;
    const box = document.getElementById(SEARCH_ID) as HTMLInputElement | null;
    if (!box || box.closest('[inert]')) return;
    e.preventDefault();
    box.focus();
    box.select();
  });
  status.emit();
}
