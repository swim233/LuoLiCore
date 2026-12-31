/** 每天的请求数：外部服务的，和插件工具登记了每天次数的。记在 feeds.db 里 */
export type RequestCounts = {
  /** 这个服务在这一天已经发了几次请求 */
  requestsOn(service: string, day: string): number;
  /**
   * 要发一次请求：这一天还没到 limit 次时记上一次，返回这是第几次；到了时不记，返回 undefined。
   * 检查和记数是一步，几个请求同时要发也不会超过 limit
   */
  reserveRequest(service: string, day: string, limit: number): number | undefined;
};

/**
 * 交给服务层、插件的工具的那一份：每次取此刻的。这次运行没有时（feeds.db 无法打开）已经用了 0 次、一律不放行：数不了次数就
 * 不能发，也不抛错
 */
export function countsFrom(current: () => RequestCounts | undefined): RequestCounts {
  return {
    requestsOn: (service, day) => current()?.requestsOn(service, day) ?? 0,
    reserveRequest: (service, day, limit) => current()?.reserveRequest(service, day, limit),
  };
}
