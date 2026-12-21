import { ApiError } from './api';

/* 数据层里各个 store 共用的几个小函数。 */

/** 去掉记录里的一个键（不改原对象；store 里的记录都是整份换新的） */
export const without = <O extends object>(o: O, key: keyof O & string): O =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key)) as O;

/** 错误的说明：Error 的 message，别的转成字 */
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 请求没成功时写给人看的原因：认得的说「核心服务未响应」，核心服务自己报的（503 正在退出等）用它的说明 */
export const reachText = (e: unknown): string =>
  e instanceof ApiError && e.status !== 0 && e.status !== 400 ? e.message : '核心服务未响应';

/** 测试连接的用时：毫秒换成秒，保留一位小数 */
export const secondsText = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(1);
