import { showLogin } from '../model/auth';
import type { AuthState } from '../model/auth';
import { closeProfile } from '../model/profile';
import { closeViewer } from '../model/viewer';
import { closeWorker } from '../model/workers';
import type { LoginHint } from '../model/auth-rules';
import { closeFull } from './actions';
import { closePop } from './now-pop';

/* 面板要走了（退出登录、开着的面板被撤掉登录）：「此刻」的小窗、看图层、资料卡、worker 详情窗收起，全屏走完收回的形变，再换成登录页。
   不等全屏的话，桌面和全屏层是在形变中途被整个拿掉的，形变的副本、暗层、锁住的滚动都会留下来。
   hint 是登录页上的提示：退出登录没有，被撤掉登录是 expired；over 是登录页上别的状态（要不要出通行密钥的钮等，session.ts 查到的）。 */
export async function leavePanel(
  hint: LoginHint | null = null,
  over: Partial<AuthState> = {},
): Promise<void> {
  closePop();
  closeViewer();
  closeProfile();
  closeWorker();
  await closeFull();
  showLogin(hint, over);
}
