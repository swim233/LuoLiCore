import { useCallback, useMemo, useState } from 'react';
import { initialValues, isChanged } from '../lib/demo';
import type { PageDef, Values } from '../pages/types';

/* 一个组件页的状态：各项当前的值、自动演示还在不在播、重播了几次。
   放在标签页的外面一层，切到「代码」再切回来，调过的值、停下的演示都还在（「代码」里的用法跟着当前的值）。
   用户动了什么（点预设、调节、恢复默认、鼠标进舞台）演示就停，各项的值留在当时的样子；「重播」回到初始值、从头播。 */
export function usePageState(page: PageDef) {
  const init = useMemo(() => initialValues(page.controls), [page]);
  const [values, setValues] = useState<Values>(init);
  const [playing, setPlaying] = useState(Boolean(page.script));
  const [run, setRun] = useState(0);
  const stop = useCallback(() => setPlaying(false), []);
  /** 用户自己改了值：演示停下 */
  const change = useCallback((next: Values) => {
    setPlaying(false);
    setValues(next);
  }, []);
  const replay = useCallback(() => {
    setValues(init);
    setRun((n) => n + 1);
    setPlaying(Boolean(page.script));
  }, [init, page]);
  return {
    init,
    values,
    /** 自动演示改值用（不停演示） */
    apply: setValues,
    change,
    stop,
    playing,
    run,
    replay,
    changed: isChanged(page.controls, values, init),
  };
}
export type PageState = ReturnType<typeof usePageState>;
