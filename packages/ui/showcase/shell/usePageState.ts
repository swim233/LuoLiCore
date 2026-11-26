import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { initialValues, isChanged } from '../lib/demo';
import type { PageDef, Values } from '../pages/types';

/* 一个组件页的状态：各项当前的值、自动演示还在不在播、重播了几次。
   放在标签页的外面一层，切到「代码」再切回来，调过的值、停下的演示都还在（「代码」里的用法跟着当前的值）。
   用户动了什么（点预设、调节、恢复默认、鼠标进舞台、在舞台里直接操作组件）演示就停，各项的值留在当时的样子；「重播」回到初始值、从头播。
   舞台里的组件写回值（拨开关、点分段）经 patch（用户自己操作，演示停）或 applyPatch（演示自己点的，不停）。 */
export function usePageState(page: PageDef) {
  const init = useMemo(() => initialValues(page.controls), [page]);
  const [values, setValues] = useState<Values>(init);
  const [playing, setPlaying] = useState(Boolean(page.script));
  const [run, setRun] = useState(0);
  /* 最新一次渲染出来的值：自动演示每一步开头读它（演示点了组件、组件写回了值以后，演示接着这个值往下走） */
  const latest = useRef(values);
  useLayoutEffect(() => {
    latest.current = values;
  }, [values]);
  const read = useCallback(() => latest.current, []);
  const stop = useCallback(() => setPlaying(false), []);
  /** 用户自己改了值：演示停下 */
  const change = useCallback((next: Values) => {
    setPlaying(false);
    setValues(next);
  }, []);
  /** 用户在舞台里直接操作组件，组件写回几项：演示停下 */
  const patch = useCallback((p: Partial<Values>) => {
    setPlaying(false);
    setValues((v) => ({ ...v, ...(p as Values) }));
  }, []);
  /** 自动演示点了舞台里的组件，组件写回几项：演示不停 */
  const applyPatch = useCallback((p: Partial<Values>) => {
    setValues((v) => ({ ...v, ...(p as Values) }));
  }, []);
  const replay = useCallback(() => {
    setValues(init);
    setRun((n) => n + 1);
    setPlaying(Boolean(page.script));
  }, [init, page]);
  return {
    init,
    values,
    read,
    /** 自动演示改值用（不停演示） */
    apply: setValues,
    change,
    patch,
    applyPatch,
    stop,
    playing,
    run,
    replay,
    changed: isChanged(page.controls, values, init),
  };
}
export type PageState = ReturnType<typeof usePageState>;
