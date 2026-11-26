import { bus } from './bus';
import { endpoint } from './endpoint';
import { prompts } from './prompts';
import { settings } from './settings';

/* 设置里的数据变了（各项、提示词、接口三项的草稿）：发总线事件 settings:update，设置部件的胶囊（缩略文字）跟着重算。
   胶囊上的字（模型、有几项没保存的修改）由这几个 store 算出来，部件的缩略文字只认总线事件和每 30 秒一次的重算。
   启动时调一次，返回取消的函数 */
export function installSettingsBus(): () => void {
  const emit = () => bus.emit('settings:update');
  const off = [settings.subscribe(emit), prompts.subscribe(emit), endpoint.subscribe(emit)];
  return () => off.forEach((f) => f());
}
