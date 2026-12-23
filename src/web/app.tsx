import { useEffect, useRef, useState } from 'react';
import { MOON_GRAD } from './components/badge/geometry';
import { fx, sky } from '@luoli/ui/fx';
import { env, particleScale } from '@luoli/ui/env';
import { fxWorker } from './fx/client';
import { MotionConfig } from 'motion/react';
import { ChatMentions } from '@luoli/ui/chat';
import { useMotionOn } from '@luoli/ui/motion';
import { ViewerHost } from './components/ViewerHost';
import { WorkerDialog } from './components/worker/WorkerDialog';
import { Desk } from './shell/Desk';
import { TopBar } from './shell/TopBar';
import { FullscreenLayer } from './shell/FullscreenLayer';
import { NowPopLayer } from './shell/NowPopLayer';
import { motionBusy } from './shell/morph';
import { Toaster } from '@luoli/ui/overlay';
import { useDesk } from './state/desk';
import { LoginPage } from './shell/LoginPage';
import { useAuth } from './model/auth';
import { devSlot } from './lib/dev-slot';
import { useAssistant } from './model/who';
import { ErrorBoundary } from './components/ErrorBoundary';
import { resetFull } from './state/actions';
import { closePop } from './state/now-pop';
import { closeViewer } from './model/viewer';

export function App() {
  const DevPanel = devSlot.Panel;
  /* 「动画」开关的设置（motionPref）立刻管新开始的转场；html 的 .still 类和 MotionConfig 用的是 motion，等正在走的动画都走完再跟上（见 motionBusy） */
  const motionPref = useMotionOn();
  const [motion, setMotion] = useState(motionPref);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const apply = () => {
      if (motionBusy()) {
        t = setTimeout(apply, 60);
        return;
      }
      setMotion(motionPref);
    };
    apply();
    return () => clearTimeout(t);
  }, [motionPref]);
  /* 正文里「提到洛璃」的高亮要认的名字（助手的显示名、唤醒词、bot 的 @用户名，由服务告诉面板）：在根上交给库的 ChatMentions */
  const assistant = useAssistant();
  /* 全屏开着时桌面在暗层后面：Tab 走不进去、读屏也不念（顶栏之后直接是全屏的窗口） */
  const fullOpen = useDesk((d) => d.full !== null);
  /* 没登录时整个面板换成登录页（顶栏、桌面、全屏都不挂）。登录成功时面板马上出来，登录页留着淡出，走完再拿掉 */
  const phase = useAuth((s) => s.phase);
  const [loginShown, setLoginShown] = useState(phase === 'login');
  useEffect(() => {
    if (phase === 'login') {
      setLoginShown(true);
      return;
    }
    const t = setTimeout(() => setLoginShown(false), 320);
    return () => clearTimeout(t);
  }, [phase]);
  const skyRef = useRef<HTMLCanvasElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    /* 窄屏、性能低、粒子数的缩放是面板读的（env），库的 fx 不认识它；星尘的 Worker 和徽记的小画布共用，由 fxWorker() 建 */
    sky.start(skyRef.current!, { narrow: () => env.narrow, lowPower: env.lowPower });
    fx.start(fxRef.current!, { worker: fxWorker(), scale: particleScale });
    let t: ReturnType<typeof setTimeout>;
    const on = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        sky.size();
        fx.size();
      }, 140);
    };
    window.addEventListener('resize', on);
    return () => {
      window.removeEventListener('resize', on);
      clearTimeout(t);
    };
  }, []);
  useEffect(() => {
    const r = document.documentElement;
    r.classList.toggle('motion', motion);
    r.classList.toggle('still', !motion);
    sky.sync();
  }, [motion]);
  return (
    <MotionConfig reducedMotion={motion ? 'never' : 'always'}>
      <ChatMentions value={assistant}>
        <svg
          width="0"
          height="0"
          style={{ position: 'absolute' }}
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            {/* 徽记的渐变：星星从上到下由淡金到金，弯月由里向外（凹处一侧偏暗）；徽记的几张 <svg> 共用 */}
            <linearGradient id="g-bd-star" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style={{ stopColor: 'var(--ll-star-pale)' }} />
              <stop offset=".55" style={{ stopColor: 'var(--ll-star)' }} />
              <stop offset="1" style={{ stopColor: 'var(--ll-star-deep)' }} />
            </linearGradient>
            <radialGradient
              id="g-bd-moon"
              gradientUnits="userSpaceOnUse"
              cx={MOON_GRAD.cx}
              cy={MOON_GRAD.cy}
              r={MOON_GRAD.r}
            >
              <stop offset=".6" style={{ stopColor: 'var(--bd-moon-lo)' }} />
              <stop offset="1" style={{ stopColor: 'var(--bd-moon-hi)' }} />
            </radialGradient>
            {/* 弯月提亮的一层：同一个渐变，亮度 ×1.35、更饱和（等待合并时弯月醒着，聚散时闪一下） */}
            <radialGradient
              id="g-bd-moon-hot"
              gradientUnits="userSpaceOnUse"
              cx={MOON_GRAD.cx}
              cy={MOON_GRAD.cy}
              r={MOON_GRAD.r}
            >
              <stop offset=".6" style={{ stopColor: 'var(--bd-moon-lo-hot)' }} />
              <stop offset="1" style={{ stopColor: 'var(--bd-moon-hi-hot)' }} />
            </radialGradient>
          </defs>
        </svg>
        <canvas id="sky" className="sky" ref={skyRef} aria-hidden="true" />
        {/* 顶栏、全屏层、登录页等别处出错时整页换成提示，星空背景和提示条留在外面 */}
        <ErrorBoundary
          at="panel"
          kind="panel"
          scope={() => document.body}
          onError={() => {
            resetFull();
            closePop();
            closeViewer();
          }}
        >
          {phase === 'panel' && (
            <>
              {/* 顶栏是 fixed 的，版面不受位置影响：放在最前面，Tab 的顺序是状态钮、（全屏时）标签条、「设置」钮、页面的内容 */}
              <TopBar />
              <div className="app" id="app" inert={fullOpen}>
                <h1 className="sr-only">
                  {import.meta.env.DEV ? 'LuoLi 星夜桌面（开发模式，模拟数据）' : 'LuoLi 星夜桌面'}
                </h1>
                <main className="main" id="main">
                  <Desk />
                </main>
              </div>
              <NowPopLayer />
              <FullscreenLayer />
            </>
          )}
          {loginShown && <LoginPage leaving={phase !== 'login'} />}
        </ErrorBoundary>
        <canvas id="fx" className="fx" ref={fxRef} aria-hidden="true" />
        {DevPanel && <DevPanel />}
        <ViewerHost />
        <WorkerDialog />
        <Toaster duration={2600} />
      </ChatMentions>
    </MotionConfig>
  );
}
