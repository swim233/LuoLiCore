import { useEffect, useState } from 'react';

/** 每隔一会儿重画一次：「今天、明天」过了零点要跟着变（任务的卡片、全屏、会话右栏的任务页用） */
export function useClockTick(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    const wake = () => document.visibilityState === 'visible' && setNow(Date.now());
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [ms]);
  return now;
}
