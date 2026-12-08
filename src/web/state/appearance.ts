import { fpsMeter } from '../lib/fps';
import { setPrefs } from '../lib/prefs';
import { resetLayout } from './actions';
import { toast } from './ui';

/* 「外观」里几项偏好的修改动作：设置部件里的「外观」组和开发模式的演示面板共用同一份，
   状态都在 lib/prefs.ts 的 prefs 里（存 localStorage），改一处另一处跟着变 */

/* 帧率显示：存偏好，同时开关帧率元素 */
export function setFps(on: boolean) {
  setPrefs({ fps: on });
  fpsMeter.set(on);
}

export function resetLayoutToDefault() {
  resetLayout();
  toast('布局恢复成默认的了');
}
