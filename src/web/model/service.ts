import { useEffect, useState } from 'react';
import { createStore, useStore } from '@luoli/ui/store';

/* 核心服务的运行信息：启动的时间（hello、status 事件里的 startedAt）。「运行信息」里的运行了多久由面板从它自己算，每分钟动一次；
   服务还没告诉面板时是 null */
export const serviceInfo = createStore<{ startedAt: number | null }>({ startedAt: null });
export const useStartedAt = () => useStore(serviceInfo, (s) => s.startedAt);

export function setStartedAt(iso: string) {
  const at = Date.parse(iso);
  const next = Number.isFinite(at) ? at : null;
  if (serviceInfo.get().startedAt !== next) serviceInfo.set({ startedAt: next });
}

/** 现在的时刻，每分钟更新一次（运行了多久用） */
export function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
