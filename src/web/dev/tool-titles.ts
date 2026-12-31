/* 开发模式的模拟数据用的工具显示名（ADR-0019）。正式的显示名写在核心服务各工具的定义里（defineTool 的 title），
   经接口和实时事件给面板；面板不认识工具，这一份只给模拟的服务用，照那边抄。 */

const MOCK_TOOL_TITLES: Readonly<Record<string, string>> = {
  search_places: '查找地点',
  plan_route: '查询路线',
  fetch: '抓取网页',
  web_search: '在线搜索',
  read_docs: '读取文档',
  call_service: '调用服务',
  create_task: '创建任务',
  list_tasks: '列出任务',
  cancel_task: '取消任务',
  update_task: '修改任务',
  try_monitor: '测试监听',
  read_feed: '查看动态',
  add_memory: '新增记忆',
  update_memory: '更新记忆',
  delete_memory: '删除记忆',
  search_history: '检索历史消息',
  read_history: '读取历史消息',
  send_file: '发送文件',
  send_text_file: '发送文本文件',
  get_original_image: '查看原图',
  run_worker: '分派 worker',
  stop_worker: '中止 worker',
  get_user_location: '查询位置',
  set_location_interval: '调整上报间隔',
  get_location_history: '查询历史位置',
  get_raw_location_history: '查询原始位置记录',
  save_file: '保存文件',
  save_text_file: '保存文本文件',
};

/** 模拟的工具的显示名；表里没有的（模拟一个删掉了的工具）没有 */
export const mockTitleOf = (name: string): { title?: string } => {
  const title = MOCK_TOOL_TITLES[name];
  return title === undefined ? {} : { title };
};
