import { useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { ChatMentions } from '@luoli/ui/chat';
import { useMotionOn } from '@luoli/ui/motion';
import { ViewerHost } from './components/ViewerHost';
import { WorkerDialog } from './components/worker/WorkerDialog';
import { motionBusy } from './shell/morph';
import { Shell } from './shell/Shell';
import { toasterRef } from './shell/toast-place';
import { Toaster } from '@luoli/ui/overlay';
import { LoginPage } from './shell/LoginPage';
import { useAuth } from './model/auth';
import { devSlot } from './lib/dev-slot';
import { useAssistant } from './model/who';
import { ErrorBoundary } from './components/ErrorBoundary';
import { resetFull } from './state/actions';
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
  /* 没登录时整个面板换成登录页。登录成功时面板马上出来，登录页留着淡出，走完再拿掉 */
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
  useEffect(() => {
    const r = document.documentElement;
    r.classList.toggle('motion', motion);
    r.classList.toggle('still', !motion);
  }, [motion]);
  return (
    <MotionConfig reducedMotion={motion ? 'never' : 'always'}>
      <ChatMentions value={assistant}>
        {/* 外壳、登录页出错时整页换成提示，提示条留在外面 */}
        <ErrorBoundary
          at="panel"
          kind="panel"
          scope={() => document.body}
          onError={() => {
            resetFull();
            closeViewer();
          }}
        >
          {phase === 'panel' && <Shell />}
          {loginShown && <LoginPage leaving={phase !== 'login'} />}
        </ErrorBoundary>
        {DevPanel && <DevPanel />}
        <ViewerHost />
        <WorkerDialog />
        <Toaster ref={toasterRef} />
      </ChatMentions>
    </MotionConfig>
  );
}
