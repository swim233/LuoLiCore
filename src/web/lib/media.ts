import { useCallback, useSyncExternalStore } from 'react';

/** 窗口合不合这一条，大小变了跟着变。样式里有同一条界线的，两处要一起改 */
export function useMedia(query: string): boolean {
  const watch = useCallback(
    (fn: () => void) => {
      const media = matchMedia(query);
      media.addEventListener('change', fn);
      return () => media.removeEventListener('change', fn);
    },
    [query],
  );
  return useSyncExternalStore(watch, () => matchMedia(query).matches);
}
