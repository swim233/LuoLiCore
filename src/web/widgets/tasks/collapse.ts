import { DUR_VANISH, EASE_OUT } from '@luoli/ui/easing';
import { useMotionOn } from '@luoli/ui/motion';
import { db } from '../../model/db';

/* 行、组进出场：高度从 0 长出来、淡入（和会话列表一样，420 ms）；收起时高度收到 0、淡出（320 ms）；动画关掉时只淡出。
   整批到的（第一次连上、重连后，db.taskBulk）直接出现，只有之后新来的才放进场动画。key：任务 id 或会话 id */
export function useCollapse() {
  const motionOn = useMotionOn();
  return (key?: number | string) =>
    ({
      initial:
        motionOn && !(key !== undefined && db.taskBulk.has(key))
          ? { height: 0, opacity: 0 }
          : false,
      animate: { height: 'auto', opacity: 1 },
      exit: motionOn
        ? {
            height: 0,
            opacity: 0,
            transition: { duration: DUR_VANISH / 1000, ease: 'easeIn' as const },
          }
        : { opacity: 0, transition: { duration: 0 } },
      transition: { duration: 0.42, ease: EASE_OUT },
    }) as const;
}
