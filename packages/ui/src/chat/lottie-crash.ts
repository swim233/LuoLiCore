/* 兜底：没想到的写法把标签页带崩了，重新打开以后别再开它（纯逻辑，存储由外面给）。
   开一张之前记下原文件地址，播放器收掉时才删（走完第一圈不算没事，可能晚几圈才出事）；正常刷新、关掉（pagehide）全删。页面起来时还留着的，
   就是上次崩的时候正开着的。用 sessionStorage：只管这一个标签页，别的标签页正在开的不算，关掉就忘。
   标签页藏着时存储里也是空的：后台被浏览器丢弃时什么脚本都不跑，留着记录的话，回来分不清是丢弃的还是崩了。 */

const OPENING = 'll-sticker-opening';
const CRASHED = 'll-sticker-crashed';

/** 读写失败（存储被禁用、满了）时当没有这回事 */
export function createCrashGuard(storage: () => Pick<Storage, 'getItem' | 'setItem'>) {
  const read = (key: string): string[] => {
    try {
      const list: unknown = JSON.parse(storage().getItem(key) ?? '[]');
      return Array.isArray(list) ? list.filter((v) => typeof v === 'string') : [];
    } catch {
      return [];
    }
  };
  const write = (key: string, list: Iterable<string>) => {
    try {
      storage().setItem(key, JSON.stringify([...list]));
    } catch {
      // 当没有这回事
    }
  };
  const crashed = new Set([...read(CRASHED), ...read(OPENING)]);
  write(CRASHED, crashed);
  write(OPENING, []);
  /** 正在开的：同一个原文件可以有几份 */
  const opening = new Map<string, number>();
  /** 页面藏着或已经离开：开着谁只记在内存里 */
  let away = false;
  const save = () => write(OPENING, away ? [] : opening.keys());
  return {
    crashed: (src: string) => crashed.has(src),
    /** 要开 src 了；返回「这一份没事了」，调几次都行 */
    enter(src: string) {
      opening.set(src, (opening.get(src) ?? 0) + 1);
      save();
      let left = false;
      return () => {
        if (left) return;
        left = true;
        const n = (opening.get(src) ?? 0) - 1;
        if (n > 0) opening.set(src, n);
        else opening.delete(src);
        save();
      };
    },
    /** 页面藏起或正常离开：开着的都不算，直到 back；这期间开、收也不写进去 */
    leave() {
      away = true;
      save();
    },
    /** 页面回到前台：开着的接着记 */
    back() {
      away = false;
      save();
    },
  };
}
