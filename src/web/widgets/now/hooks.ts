import { useEffect, useState } from 'react';
import { bus } from '../../model/bus';
import { nowModel } from '../../model/nowModel';
import type { Session } from '../../model/nowModel';
import { dayKey, msToNextDay } from './term-days';

/* 「此刻」的全屏、小窗共用的几样：会话变了重渲染、每个会话对象一个终端的键、按会话 id 找会话 */

/** 「此刻」的会话（进行中的、最近结束的）变了、会话列表整批换了、历史消息取到了（seed：右栏「这次回复」、左栏的时间都从行里算）：返回一个变的数，当 rev 用 */
export function useNowSessions() {
  const [n, setN] = useState(0);
  useEffect(
    () =>
      nowModel.sub((type) => {
        if (type === 'sessions' || type === 'seed') setN((x) => x + 1);
      }),
    [],
  );
  useEffect(() => {
    const off = bus.on('data:reset', () => setN((x) => x + 1));
    return off;
  }, []);
  return n;
}

/** 每隔 ms 毫秒重渲染一次（「3 分钟前」要变、用时要走） */
export function useTick(ms: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

/** 「现在」的时刻，只在过了本地零点后 1 秒更新一次（终端里换日的分隔：「今天」「昨天」跟着变）。页面在后台时定时器会被拖慢、电脑睡眠，回到前台时马上核对一次 */
export function useDayNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer = 0;
    const arm = () => {
      timer = window.setTimeout(() => {
        setNow(Date.now());
        arm();
      }, msToNextDay(Date.now()));
    };
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      setNow((prev) => (dayKey(prev) === dayKey(Date.now()) ? prev : Date.now()));
    };
    arm();
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);
  return now;
}

/* 终端的键：一个会话对象一个。会话被拿掉（空闲清理、缩回）后还在显示时对象没变，键也不变，终端不重建（滚动位置、贴底状态都在）；
   同一个会话再回复时接着用原来的对象（nowModel 的 retained），也不重建；换成别的对象才重建（从底部开始） */
const sessKeys = new WeakMap<Session, number>();
let sessKeyN = 0;
export const sessKey = (s: Session) => {
  let k = sessKeys.get(s);
  if (k === undefined) sessKeys.set(s, (k = ++sessKeyN));
  return s.convId + '#' + k;
};
export const sessionFor = (id: string | null) =>
  id
    ? nowModel.get(id) || (nowModel.last && nowModel.last.convId === id ? nowModel.last : null)
    : null;
