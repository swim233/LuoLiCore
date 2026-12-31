import { createStore, useStore } from '@luoli/ui/store';
import type { TodayPreset } from './today-preset';

/** 模拟的网页会话发言人名字（真实的服务里是 LUOLI_WEB_NAME）：模拟的状态、对话接口、演示数据里的网页会话都用它 */
export const WEB_AUTHOR = '星河';

/* 演示控制面板自己的状态：面板是否展开、当前的数据档位、模拟的设置接口怎么回（改设置、保存提示词成功、被拒、没响应；
   测试连接通、不通、没响应；服务装上了、缺环境变量、一个都没有） */
export type Dataset = 'empty' | 'normal' | 'big' | 'noweb';
export const devUi = createStore<{
  open: boolean;
  dataset: Dataset;
  settingsSave: 'ok' | 'reject' | 'fail';
  /** 测试连接（模型接口、凭据、向量服务）的结果：通、不通、核心服务没响应 */
  settingsProbe: 'ok' | 'fail' | 'down';
  /** 模型来源「获取模型列表」的结果 */
  modelList: 'ok' | 'fail' | 'unsupported';
  /** 服务：插件声明的服务装上了、缺环境变量没装上、一个都没有 */
  service: 'installed' | 'missing' | 'none';
  /** 「历史消息」一组的索引状态：已就绪、正在计算、不可用（向量服务连不上）、未启用、检索库打不开（这一组写「不可用」） */
  historyState: 'ready' | 'computing' | 'failed' | 'disabled' | 'nodb';
  /** 今天的汇总的数据档位（只存内存，刷新回到「实际」） */
  today: TodayPreset;
  /** 模拟的合并往事怎么回：真合并（照种子里的计划动，没有可动的回无需合并）、无需合并、失败（500） */
  memoryMerge: 'real' | 'nothing' | 'fail';
  /** 模拟的核心服务在不在：连接中断时点左上角的「立即重连」，在就连上，不在就还是断着 */
  serverUp: boolean;
  /** 刚打开就连不上：手上什么数据都没有（从来没取到过），各处写「读取失败」；连上后数据一次到位 */
  neverLoaded: boolean;
}>({
  open: false,
  dataset: 'normal',
  settingsSave: 'ok',
  settingsProbe: 'ok',
  modelList: 'ok',
  service: 'installed',
  historyState: 'ready',
  today: 'actual',
  memoryMerge: 'real',
  serverUp: true,
  neverLoaded: false,
});
export const useDevUi = <R>(sel: (s: ReturnType<typeof devUi.get>) => R) => useStore(devUi, sel);
export const toggleDemo = (open = !devUi.get().open) => devUi.set({ open });
