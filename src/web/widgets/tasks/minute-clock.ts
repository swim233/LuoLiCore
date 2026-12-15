import { useEffect, useState } from 'react';

const MIN = 60_000;

/* 每分钟重画一次，对齐到离下次触发的整分钟（「23 分钟后」正好在这一刻变）。没有下次触发（只有监听任务）时不用。
   标签页在后台时定时器会被拖慢，回到前台马上重画。重画时取现在的时刻（Date.now()），这里只是个叫醒的钟；只让用它的这张卡片重画，不是每秒。 */
export function useMinuteClock(due: number | null): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (due === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      const wait = (((due - Date.now()) % MIN) + MIN) % MIN || MIN;
      timer = setTimeout(() => {
        setTick((n) => n + 1);
        arm();
      }, wait + 20);
    };
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      setTick((n) => n + 1);
      arm();
    };
    arm();
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [due]);
}
