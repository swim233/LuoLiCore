import { useCallback, useRef } from 'react';
import { useMotionOn } from '../../src/motion';
import { ENTRIES, categoryOf } from '../entries';
import { copyBody } from '../lib/demo';
import { useZoom } from '../lib/prefs';
import type { PageDef, Values } from '../pages/types';
import { CodeLines, CopyButton, useCopied } from './CodeBlock';
import { DemoStage } from './DemoStage';
import { PropsCard } from './PropsCard';
import { Tune } from './Tune';
import { useAutoDemo } from './useAutoDemo';
import type { PageState } from './usePageState';

/* 「预览」标签：左边一列是大舞台和「调节」，右边窄的一列是「用法」和「相关」，下面通栏是属性表；窄了以后右边那列排到下面。
   用法里只放用法的几行（右边这一栏窄，引入的几行在「代码」标签里看），复制的是引入加用法，能直接贴进文件。
   自动演示在这里起：动画开着、还在播、有脚本时才播；顶栏的动画开关变了马上跟着（关了就停，开了从头播）；
   缩放变了也从头播（指针的位置是按缩放算的）。
   舞台里的组件能把值写回来（set）：用户操作的让演示停下，演示自己点的那几下（clicking 为 true 的那一刻）不停；
   用户直接在舞台里按下、按键（真的事件）也让演示停，所以用键盘操作舞台里的组件同样算 */
export function Preview({ id, page, state }: { id: string; page: PageDef; state: PageState }) {
  const box = useRef<HTMLDivElement>(null);
  const motion = useMotionOn();
  const zoom = useZoom();
  const auto = state.playing && Boolean(page.script) && motion;
  const clicking = useRef(false);
  const pointer = useAutoDemo({
    id,
    page,
    init: state.init,
    apply: state.apply,
    read: state.read,
    clicking,
    box,
    active: auto,
    restartKey: `${state.run}:${zoom}`,
  });
  const { patch, applyPatch } = state;
  const set = useCallback(
    (p: Partial<Values>) => (clicking.current ? applyPatch(p) : patch(p)),
    [patch, applyPatch],
  );
  const [done, copy] = useCopied();
  const imports = page.imports(state.values);
  const usage = page.usage(state.values);
  const related = page.related.flatMap((id) => ENTRIES.find((e) => e.id === id) ?? []);
  return (
    <div className="sp-preview">
      <div className="sp-cols">
        <div className="sp-col-main">
          <DemoStage
            page={page}
            category={categoryOf(ENTRIES.find((e) => e.id === id)!).id}
            values={state.values}
            boxRef={box}
            run={state.run}
            auto={auto}
            motion={motion}
            pointer={pointer}
            onMouseEnter={state.stop}
            onUser={state.stop}
            onSet={set}
            onPreset={(key, value) => state.change({ ...state.values, [key]: value })}
            onReplay={state.replay}
          />
          <Tune
            controls={page.controls}
            values={state.values}
            changed={state.changed}
            onChange={state.change}
            onReset={() => state.change(state.init)}
          />
        </div>
        <aside className="sp-col-side">
          <section className="sp-card" data-card="用法">
            <header className="sp-card-head">
              <h3>用法</h3>
              <CopyButton text={copyBody(imports, usage)} done={done} copy={copy} />
            </header>
            <CodeLines code={usage} />
          </section>
          {related.length > 0 && (
            <section className="sp-card" data-card="相关">
              <header className="sp-card-head">
                <h3>相关</h3>
              </header>
              <div className="sp-related">
                {related.map((e) => (
                  <a key={e.id} href={`#${e.id}`}>
                    <span>{e.title}</span>
                    {e.name && <code>{e.name}</code>}
                  </a>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>
      <PropsCard tables={page.tables} />
    </div>
  );
}
