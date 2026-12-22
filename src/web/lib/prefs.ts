import { createStore, useStore } from '@luoli/ui/store';
import { storage } from '@luoli/ui/storage';
import { getMotionMode, setMotionMode } from '@luoli/ui/motion';
import { isRangeKey } from '../widgets/today/range';
import type { RangeKey } from '../widgets/today/range';

/* 用户偏好：存 localStorage。以前存过的 hover（悬停效果）、collapse、autoNow（「此刻」自动展开、缩回，已经没有这两项）读的时候忽略，下次存时不再写回。
   动画开关只在组件库里（@luoli/ui/motion，读它用 motionOn()、useMotionOn()），库不存储：这里替它记住用户的选择。
   只有用户亲手拨过开关才记住（存成 motion: true/false），启动时交给库；没拨过不存这一项，库跟随系统的「减少动态效果」 */
const PREFS_KEY = 'luoli-webui-demo-prefs-v2';
const stored: Record<string, unknown> =
  storage.get<Record<string, unknown> | null>(PREFS_KEY, {}) || {};
/** 数据统计里看哪张图（卡片和全屏共用） */
export type TodayChartKind = 'reply' | 'token';
interface Prefs {
  fps: boolean;
  statsRange: RangeKey;
  todayChart: TodayChartKind;
}
export const prefs = createStore<Prefs>({
  fps: stored.fps === true,
  todayChart: stored.todayChart === 'token' ? 'token' : 'reply',
  statsRange: isRangeKey(stored.statsRange) ? stored.statsRange : 'today',
});
if (typeof stored.motion === 'boolean') setMotionMode(stored.motion ? 'on' : 'off');
export const usePrefs = <R>(sel: (p: Prefs) => R) => useStore(prefs, sel);

function save() {
  const p = prefs.get();
  const motion = getMotionMode();
  storage.set(
    PREFS_KEY,
    Object.assign(
      { fps: p.fps },
      /* 默认的「回复」「今天」不存 */
      p.todayChart === 'reply' ? {} : { todayChart: p.todayChart },
      p.statsRange === 'today' ? {} : { statsRange: p.statsRange },
      motion === 'system' ? {} : { motion: motion === 'on' },
    ),
  );
}
export function setPrefs(patch: Partial<Prefs>) {
  prefs.set(patch);
  save();
}
/* 用户亲手拨开关 */
export function chooseMotion(on: boolean) {
  setMotionMode(on ? 'on' : 'off');
  save();
}
