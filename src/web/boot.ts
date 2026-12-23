import { fpsMeter } from './lib/fps';
import { startLitGrain } from '@luoli/ui/lit';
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
import { closeFull } from './state/actions';
import { leavePanel } from './state/leave';
import { closePop, nowPop } from './state/now-pop';
import { installBubbleFrame, installPicMotion, refreshPicMotion } from '@luoli/ui/chat';
import { hideGlides, installWheel } from '@luoli/ui/scroll';
import { installDim } from './shell/dim';
import { installLit } from './shell/lit';
import { morphStore, motionBusy } from './shell/morph';
import { chatEscAbort } from './widgets/chat/chatEsc';
import { escHooks } from './lib/dev-slot';

/* 启动：部件注册、全局的键盘与窗口事件。数据源不在这里启动：登录着才启动（session.ts 的 initSession、enterPanel） */
export function boot() {
  {
    const r = document.documentElement;
    r.classList.toggle('motion', motionOn());
    r.classList.toggle('still', !motionOn());
  }
  fpsMeter.set(prefs.get().fps);
  // 桌面卡片的光面：抖动的噪点贴图，写进 --ll-lit-grain，按 devicePixelRatio 铺成和屏幕像素一比一
  startLitGrain();
  registerWidget(NOW_DEF);
  registerWidget(SESSIONS_DEF);
  registerWidget(SETTINGS_DEF);
  registerWidget(STATS_DEF);
  registerWidget(TASKS_DEF);
  /* 退出登录、登录被撤掉时，会话层回登录页之前先收起面板上开着的东西 */
  setLeaveView(leavePanel);
  /* 桌面卡片的入场：全屏、形变一开始，已经入场的卡片全部退场 */
  installLit();
  /* 和核心服务的连接断了：整页的光面压暗（库的 data-lit-dim） */
  installDim();
  /* 设置里有没生效的草稿（接口四项、提示词的编辑）时，刷新或关页面前浏览器问一次 */
  installDraftGuard();
  /* 窗口开始形变（打开、关闭、切换全屏）时悬停高亮淡掉：高亮是库的，不认识外壳，由这里在有活着的形变时通知它
     （形变的复制层里留着的是开始那一刻的样子）；等鼠标再动、那一行停稳了再出现 */
  morphStore.subscribe(() => {
    if (morphStore.get().list.some((m) => !m.dead)) hideGlides();
  });
  /* 滚轮缓动：形变期间不接管（motionBusy 是外壳的判断） */
  installWheel({ busy: motionBusy });
  /* 气泡外框的补间（库的聊天气泡）也一样：形变期间不补间 */
  installBubbleFrame({ busy: motionBusy });
  /* 动态、视频贴纸：形变途中停；全屏开着时，被盖在下面的桌面上的也停 */
  installPicMotion({
    held: (el) => motionBusy() || (!!desk.get().full && !el.closest('#fs')),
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
  /* Esc：⓪ 气泡里放大播放着视频（库的 .ll-f-theater）、看图层或资料卡开着（库的 .ll-viewer、.ll-profile）→ 这一次 Esc 只收起它们，这里什么都不做；
     ① 对话正在生成且对话是当前操作的部件 → 中止；② 额外的处理（开发模式：演示面板开着且焦点在里面 → 收起）；③ 全屏 → 退出；④ 「此刻」的小窗开着 → 收起；⑤ 收起弹出框。
     ⓪ 的收起是库做的：焦点在放大的那块里时它自己处理按键，焦点在别处（点了页面别处）时是浏览器的「关闭请求」（CloseWatcher）收起它；
     不看一眼的话，同一个 Esc 会同时收起放大、又退出全屏或中止回复 */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.querySelector('.ll-f-theater')) return;
    // 看图层、资料卡开着（含收起的动画还没放完）：这一次 Esc 是它们的，收起它们，不退出全屏、不中止回复
    if (document.querySelector('.ll-viewer, .ll-profile, .wk-dlg')) return;
    if (chatEscAbort()) {
      e.preventDefault();
      return;
    }
    if (escHooks.some((h) => h(e))) return;
    if (desk.get().full) {
      closeFull();
      return;
    }
    if (nowPop.get().open) {
      closePop();
      return;
    }
  });
  status.emit();
  setTimeout(warmFs, 700);
}
/* 第一次进全屏时，显卡要现编模糊用的着色器，第一帧会卡一下。页面空闲时先在角落里用一个几乎看不见的小块
   把背景模糊和内容模糊各走一遍，之后第一次进全屏就和以后一样顺 */
function warmFs() {
  if (!motionOn()) return;
  const g = document.createElement('div');
  g.setAttribute('aria-hidden', 'true');
  g.style.cssText =
    'position:fixed;left:0;bottom:0;width:48px;height:48px;opacity:.01;pointer-events:none;z-index:1;-webkit-backdrop-filter:blur(7px);backdrop-filter:blur(7px)';
  const inner = document.createElement('div');
  inner.style.cssText = 'width:100%;height:100%;font-size:12px;color:var(--ll-fg)';
  inner.textContent = '洛璃';
  g.append(inner);
  document.body.append(g);
  const a = inner.animate(
    [
      { filter: 'blur(24px)', transform: 'scale(1.6)' },
      { filter: 'blur(0px)', transform: 'none' },
    ],
    { duration: 360 },
  );
  a.finished.catch(() => {}).then(() => g.remove());
}
