import { showLogin } from '../model/auth';
import type { AuthState } from '../model/auth';
import { closeProfile } from '../model/profile';
import { closeViewer } from '../model/viewer';
import { closeWorker } from '../model/workers';
import type { LoginHint } from '../model/auth-rules';
import { resetListFilter } from '../widgets/sessions/list-filter';
import { closeFull } from './actions';
import { desk } from './desk';

/* 面板要走了（退出登录、开着的面板被撤掉登录）：看图层、资料卡、worker 详情窗收起，整页走完收回的形变，右列换回卡片，左列的筛选和搜索清掉，再换成登录页。
   不等的话，整页是在形变中途被整个拿掉的，形变的副本会留下来。
   hint 是登录页上的提示：退出登录没有，被撤掉登录是 expired；over 是登录页上别的状态（要不要出通行密钥的钮等，session.ts 查到的）。 */
export async function leavePanel(
  hint: LoginHint | null = null,
  over: Partial<AuthState> = {},
): Promise<void> {
  closeViewer();
  closeProfile();
  closeWorker();
  await closeFull();
  desk.set({ info: false });
  resetListFilter();
  showLogin(hint, over);
}
