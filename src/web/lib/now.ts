import { useEffect, useState } from 'react';

/** 隔 ms 毫秒重渲染一次，返回最近一次重算的时刻（「3 分钟前」要变、用时要走、「今天、明天」过了零点要跟着变）。
    不用返回值也会重渲染。ms 变了重新订阅，wake、on 取挂上时的。
    - wake：标签页回到前台时马上重算一次（后台的定时器会被拖慢、电脑睡眠）；不写则只等定时器；
    - on：另外的触发：拿到「重算」函数，返回取消订阅的函数。 */
export function useNow(
  ms: number,
  opts: { wake?: boolean; on?: (refresh: () => void) => () => void } = {},
): number {
  const { wake, on } = opts;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = setInterval(refresh, ms);
    const off = on?.(refresh);
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    if (wake) document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      off?.();
      if (wake) document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ms]);
  return now;
}
