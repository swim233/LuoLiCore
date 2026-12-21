/** 等 ms 毫秒：模拟接口的延迟、演示里的停顿 */
export const delay = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
