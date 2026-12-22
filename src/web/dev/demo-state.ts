import { createStore, useStore } from '@luoli/ui/store';
import type { TodayPreset } from './today-preset';

/** 模拟的网页会话发言人名字（真实的服务里是 LUOLI_WEB_NAME）：模拟的状态、对话接口、演示数据里的网页会话都用它 */
export const WEB_AUTHOR = '星河';

/* 演示控制面板自己的状态：面板是否展开、当前的数据档位、模拟的设置接口怎么回（改设置、保存提示词成功、被拒、没响应；读设置、提示词成功、失败；
   测试连接和测试凭据通、不通、没响应；服务装上了、缺环境变量、一个都没有；在线搜索的 key 设没设） */
export type Dataset = 'empty' | 'normal' | 'big' | 'noweb';
export const devUi = createStore<{
  open: boolean;
  dataset: Dataset;
  settingsSave: 'ok' | 'reject' | 'fail';
  settingsRead: 'ok' | 'fail';
  settingsProbe: 'ok' | 'fail' | 'down';
  /** 服务：插件声明的服务装上了、缺环境变量没装上、一个都没有 */
  service: 'installed' | 'missing' | 'none';
  /** 在线搜索的 API key（ADR-0023）：设置了、没设置 */
  exaKey: 'set' | 'unset';
  /** 测试凭据（POST /api/settings/probe）的结果：通、不通、被拒（400）、核心服务没响应 */
  credProbe: 'ok' | 'fail' | 'reject' | 'down';
  /** 「历史消息」一组的索引状态：已就绪、正在计算、不可用（向量服务连不上）、未启用、检索库打不开（这一组写「不可用」） */
  historyState: 'ready' | 'computing' | 'failed' | 'disabled' | 'nodb';
  /** 向量服务的测试连接（POST /api/settings/history/test）：通、不通（连不上接口）、核心服务没响应 */
  historyProbe: 'ok' | 'fail' | 'down';
  /** 用量：实际、今天的数超过上限、一次都没有、接口不给调用数 */
  usage: 'normal' | 'over' | 'none' | 'absent';
  /** 插件给「浏览器渲染」开关报的状态（ADR-0025）：整句字；空的是没有状态 */
  renderStatus: string;
  /** 场景：默认（一个和风天气）；两个服务加一组带两项凭据的插件工具（验全部照接口画） */
  scene: 'default' | 'wide';
  /** 今天的汇总的数据档位（只存内存，刷新回到「实际」） */
  today: TodayPreset;
  /** 模拟的记忆接口：读取成功、失败 */
  memoryRead: 'ok' | 'fail';
  /** 模拟的立即合并怎么回：真合并（照种子里的计划动，没有可动的回无需合并）、无需合并、正在合并（409）、失败（500）、很慢（20 秒） */
  memoryMerge: 'real' | 'nothing' | 'busy' | 'fail' | 'slow';
  /** 模拟的核心服务在不在：连接中断时点顶栏的「立即重连」，在就连上，不在就还是断着 */
  serverUp: boolean;
  /** 刚打开就连不上：手上什么数据都没有（从来没取到过），各处写「读取失败」；连上后数据一次到位 */
  neverLoaded: boolean;
  /** 登录与账号（第 9 阶段第 7 步）：点登录（任意密码）的结果、点通行密钥登录的结果、账号里通行密钥有几把、改密码的结果、添加通行密钥的结果 */
  loginResult: 'ok' | 'wrong' | 'locked' | 'paused' | 'down';
  passkeyResult: 'ok' | 'fail' | 'cancel' | 'down';
  keyCount: 0 | 1 | 3;
  /** 这个地址能不能用通行密钥（真实的服务里经 127.0.0.1 打开时不能）：登录页的通行密钥钮、账号里添加通行密钥的钮跟着变 */
  passkeyAvailable: boolean;
  pwResult: 'ok' | 'wrong' | 'down';
  keyAddResult: 'ok' | 'wrong' | 'exists' | 'fail' | 'cancel';
  /** 看图层里描述的状态（点开看详情）：有描述、生成中、生成中几秒后写好、写不出、没有这一块 */
  viewerDesc: 'done' | 'pending' | 'later' | 'failed' | 'none';
  /** 资料卡的接口（人和群的资料、按用户名找人）：正常、慢 2 秒、出错 */
  profileApi: 'ok' | 'slow' | 'error';
  /** 「取消任务」会不会失败（演示控制的钮上写开、关，点了马上刷新；模拟服务里的 cancelFail 跟着它） */
  cancelFail: boolean;
}>({
  open: false,
  dataset: 'normal',
  settingsSave: 'ok',
  settingsRead: 'ok',
  settingsProbe: 'ok',
  service: 'installed',
  exaKey: 'set',
  credProbe: 'ok',
  historyState: 'ready',
  historyProbe: 'ok',
  usage: 'normal',
  renderStatus: 'obscura 0.2.8',
  scene: 'default',
  today: 'actual',
  memoryRead: 'ok',
  memoryMerge: 'real',
  serverUp: true,
  neverLoaded: false,
  loginResult: 'ok',
  passkeyResult: 'ok',
  keyCount: 3,
  passkeyAvailable: true,
  pwResult: 'ok',
  keyAddResult: 'ok',
  viewerDesc: 'done',
  profileApi: 'ok',
  cancelFail: false,
});
export const useDevUi = <R>(sel: (s: ReturnType<typeof devUi.get>) => R) => useStore(devUi, sel);
export const toggleDemo = (open = !devUi.get().open) => devUi.set({ open });
