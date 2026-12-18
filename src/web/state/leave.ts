import { showLogin } from '../model/auth';
import type { LoginHint } from '../model/auth-rules';
import { closeFull } from './actions';
import { closePop } from './now-pop';

/* 面板要走了（退出登录、开着的面板被撤掉登录）：「此刻」的小窗收起、全屏走完收回的形变，再换成登录页。
   不等全屏的话，桌面和全屏层是在形变中途被整个拿掉的，形变的副本、暗层、锁住的滚动都会留下来。
   hint 是登录页上的提示：退出登录没有，被撤掉登录是 expired。 */
export async function leavePanel(hint: LoginHint | null = null): Promise<void> {
  closePop();
  await closeFull();
  showLogin(hint);
}
