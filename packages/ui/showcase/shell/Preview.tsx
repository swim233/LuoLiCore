import { useRef } from 'react';
import { useMotionOn } from '../../src/motion';
import { ENTRIES } from '../entries';
import { copyBody } from '../lib/demo';
import { useZoom } from '../lib/prefs';
import type { PageDef } from '../pages/types';
import { CodeLines, CopyButton, useCopied } from './CodeBlock';
import { DemoStage } from './DemoStage';
import { PropsCard } from './PropsCard';
import { Tune } from './Tune';
import { useAutoDemo } from './useAutoDemo';
import type { PageState } from './usePageState';

/* 「预览」标签：左边一列是大舞台和「调节」，右边窄的一列是「用法」和「相关」，下面通栏是属性表；窄了以后右边那列排到下面。
   用法里只放用法的几行（右边这一栏窄，引入的几行在「代码」标签里看），复制的是引入加用法，能直接贴进文件。
   自动演示在这里起：动画开着、还在播、有脚本时才播；顶栏的动画开关变了马上跟着（关了就停，开了从头播）；
   缩放变了也从头播（指针的位置是按缩放算的） */
export function Preview({ page, state }: { page: PageDef; state: PageState }) {
  const box = useRef<HTMLDivElement>(null);
  const motion = useMotionOn();
  const zoom = useZoom();
  const auto = state.playing && Boolean(page.script) && motion;
  const pointer = useAutoDemo(page, state.init, state.apply, box, auto, `${state.run}:${zoom}`);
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
            values={state.values}
            boxRef={box}
            run={state.run}
            auto={auto}
            motion={motion}
            pointer={pointer}
            onMouseEnter={state.stop}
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
      <PropsCard table={page.table} />
    </div>
  );
}
