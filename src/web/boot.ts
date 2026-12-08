import { fpsMeter } from './lib/fps';
import { startLitGrain } from '@luoli/ui/lit';
import { motionOn } from '@luoli/ui/motion';
import { prefs } from './lib/prefs';
import { installDraftGuard } from './model/drafts';
import { installSettingsBus } from './model/settings-bus';
import { getSource } from './model/source';
import { status } from './model/status';
import { NOW_DEF } from './widgets/now/Now';
import { SESSIONS_DEF } from './widgets/sessions/Sessions';
import { CHAT_DEF } from './widgets/chat/Chat';
import { SETTINGS_DEF } from './widgets/settings/Settings';
import { TASKS_DEF } from './widgets/tasks/Tasks';
import { TODAY_DEF } from './widgets/today/Today';
import { desk, registerWidget } from './state/desk';
import { closeFull, setArranging } from './state/actions';
import { closePop, nowPop } from './state/now-pop';
import { popHandle } from './state/ui';
import { installBubbleFrame } from '@luoli/ui/chat';
import { hideGlides, installWheel } from '@luoli/ui/scroll';
import { installDim } from './shell/dim';
import { installLit } from './shell/lit';
import { morphStore, motionBusy } from './shell/morph';
import { chatEscAbort } from './widgets/chat/chatEsc';
import { escHooks } from './lib/dev-slot';

/* 启动：数据源、部件注册、全局的键盘与窗口事件。
   todayAlways：今日概况是不是一开始就在注册表里。正式构建里是；开发模式照 demo，由演示面板的按钮运行时新增 */
export function boot({ todayAlways }: { todayAlways: boolean }) {
  {
    const r = document.documentElement;
    r.classList.toggle('motion', motionOn());
    r.classList.toggle('still', !motionOn());
  }
  fpsMeter.set(prefs.get().fps);
  // 桌面卡片的光面：抖动的噪点贴图，写进 --ll-lit-grain，按 devicePixelRatio 铺成和屏幕像素一比一
  startLitGrain();
  getSource().start();
  registerWidget(NOW_DEF);
  registerWidget(SESSIONS_DEF);
  registerWidget(CHAT_DEF);
  registerWidget(SETTINGS_DEF);
  if (todayAlways || desk.get().layout.extra.includes('today')) registerWidget(TODAY_DEF);
  registerWidget(TASKS_DEF);
  /* 桌面卡片的入场：整理、全屏、形变一开始，已经入场的卡片全部退场 */
  installLit();
  /* 和核心服务的连接断了：整页的光面压暗（库的 data-lit-dim） */
  installDim();
  /* 设置里有没生效的草稿（接口三项、提示词的编辑）时，刷新或关页面前浏览器问一次 */
  installDraftGuard();
  /* 设置的胶囊上写的字（模型、有几项没保存的修改）跟着设置、提示词、草稿变 */
  installSettingsBus();
  /* 窗口开始形变（缩成胶囊、全屏、桌面重排）时悬停高亮淡掉：高亮是库的，不认识外壳，由这里在有活着的形变时通知它
     （形变的复制层里留着的是开始那一刻的样子）；等鼠标再动、那一行停稳了再出现 */
  morphStore.subscribe(() => {
    if (morphStore.get().list.some((m) => !m.dead)) hideGlides();
  });
  /* 滚轮缓动：形变、让位动画、拖动副本飞回期间不接管（motionBusy 是外壳的判断） */
  installWheel({ busy: motionBusy });
  /* 气泡外框的补间（库的聊天气泡）也一样：形变、让位动画期间不补间 */
  installBubbleFrame({ busy: motionBusy });
  /* Esc：⓪ 气泡里放大播放着视频（库的 .ll-f-theater）→ 这一次 Esc 只收起放大，这里什么都不做；
     ① 对话正在生成且对话是当前操作的部件 → 中止；② 额外的处理（开发模式：演示面板开着且焦点在里面 → 收起）；③ 全屏 → 退出；④ 整理模式 → 退出；⑤ 「此刻」的小窗开着 → 收起；⑥ 收起弹出框。
     ⓪ 的收起是库做的：焦点在放大的那块里时它自己处理按键，焦点在别处（点了页面别处）时是浏览器的「关闭请求」（CloseWatcher）收起它；
     不看一眼的话，同一个 Esc 会同时收起放大、又退出全屏或中止回复 */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.querySelector('.ll-f-theater')) return;
    if (chatEscAbort()) {
      e.preventDefault();
      return;
    }
    if (escHooks.some((h) => h(e))) return;
    if (desk.get().full) {
      closeFull();
      return;
    }
    if (desk.get().arranging) {
      setArranging(false);
      return;
    }
    if (nowPop.get().open) {
      closePop();
      return;
    }
    popHandle.close();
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
