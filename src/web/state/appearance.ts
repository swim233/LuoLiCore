import { fpsMeter } from '../lib/fps';
import { setPrefs } from '../lib/prefs';

/* 「外观」里几项偏好的修改动作（设置部件里的「外观」组用），状态都在 lib/prefs.ts 的 prefs 里（存 localStorage） */

/* 帧率显示：存偏好，同时开关帧率元素 */
export function setFps(on: boolean) {
  setPrefs({ fps: on });
  fpsMeter.set(on);
}
