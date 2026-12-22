import { useSyncExternalStore } from 'react';
import { endpoint } from './endpoint';
import { endpointDrafted } from './endpoint-rules';
import { history, historyDraftCount } from './history';
import { draftedIds, prompts } from './prompts';
import { serviceCreds, svcDraftTotal } from './service-creds';
import { settings } from './settings';

/* 草稿：设置里点了钮才生效的几处没生效的内容 —— 模型的接口四项、提示词的编辑（ADR-0016）、各个服务的凭据（ADR-0023）、
   「历史消息」一组的语义检索五项。各自留在自己的 store 里（endpoint.ts、prompts.ts、service-creds.ts、history.ts），只留在页面的状态里：切到别的分组、关掉全屏再打开都还在，刷新就没了，
   不进浏览器的存储。这里只管数：分组名后面的数字徽标，和有草稿时刷新、关页面前让浏览器问一次。 */

/** 一个分组有几份草稿（接口四项里改了几项、提示词有几份没保存、各个服务的凭据和语义检索五项改了几项）；别的分组没有草稿 */
export function draftCount(group: string): number {
  if (group === 'model') return endpointDrafted(endpoint.get().drafts, settings.get().items).length;
  if (group === 'prompts') return draftedIds(prompts.get()).length;
  if (group === 'tools') return svcDraftTotal() + historyDraftCount();
  return 0;
}

/** 全部草稿的数目 */
export const draftTotal = (): number =>
  draftCount('model') + draftCount('prompts') + draftCount('tools');

function subscribeAll(fn: () => void): () => void {
  const off = [
    endpoint.subscribe(fn),
    settings.subscribe(fn),
    prompts.subscribe(fn),
    serviceCreds.subscribe(fn),
    history.subscribe(fn),
  ];
  return () => off.forEach((f) => f());
}

/** 分组名后面的数字 */
export const useDraftCount = (group: string): number =>
  useSyncExternalStore(subscribeAll, () => draftCount(group));

/** 页面是我们自己要重新加载的（退出登录、登录被撤掉后清掉面板里的数据，见 session.ts）：这一次不问。草稿本来就跟着登录一起丢 */
let skipGuard = false;
export function skipDraftGuard() {
  skipGuard = true;
}

/** 有草稿时刷新或关页面前，浏览器问一次；没有草稿时不问。返回取消的函数 */
export function installDraftGuard(): () => void {
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (!skipGuard && draftTotal() > 0) e.preventDefault();
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  return () => window.removeEventListener('beforeunload', onBeforeUnload);
}
