import { createStore, useStore } from '@luoli/ui/store';

/* 核心服务的运行信息：启动的时间（hello、status 事件里的 startedAt）。「运行信息」里的运行了多久由面板从它自己算，每分钟动一次；
   服务还没告诉面板时是 null */
const serviceInfo = createStore<{ startedAt: number | null }>({ startedAt: null });
export const useStartedAt = () => useStore(serviceInfo, (s) => s.startedAt);

export function setStartedAt(iso: string) {
  const at = Date.parse(iso);
  const next = Number.isFinite(at) ? at : null;
  if (serviceInfo.get().startedAt !== next) serviceInfo.set({ startedAt: next });
}
