/* localStorage 可能不可用（隐私窗口、禁用存储）：读写都包 try/catch，失败时页面照常工作 */

/* Node 25 起全局多了一个 localStorage 的取值函数，没给 --localstorage-file 时一读就打一行 ExperimentalWarning（跑测试时每次都出现）。
   所以没有 window、而且全局的 localStorage 是这种取值函数时，不去读它，当作没有存储；
   浏览器里（有 window）照旧读；测试里 vi.stubGlobal 放上去的假的是普通的值，不是取值函数，也照旧读 */
function area(): Storage | null {
  if (
    typeof window === 'undefined' &&
    Object.getOwnPropertyDescriptor(globalThis, 'localStorage')?.get
  )
    return null;
  return localStorage;
}

export const storage = {
  get<T>(k: string, d: T): T {
    try {
      const v = area()?.getItem(k);
      return v == null ? d : (JSON.parse(v) as T);
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown) {
    try {
      area()?.setItem(k, JSON.stringify(v));
    } catch {
      /* 存不了就算了 */
    }
  },
  del(k: string) {
    try {
      area()?.removeItem(k);
    } catch {
      /* 同上 */
    }
  },
};
