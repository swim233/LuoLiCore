import { useEffect, useRef, useState } from 'react';
import { fx, sky } from '../src/fx';
import { Toaster, TooltipProvider } from '../src/overlay';
import type { StageKind } from './components/Stage';
import { ENTRIES, ENTRY_IDS, HOME, sectionOf } from './entries';
import { Home } from './home/Home';
import { startFx, startSky } from './lib/fx-boot';
import { useHashRoute } from './lib/hash';
import { useToastDuration, useToasterOn } from './lib/overlay-prefs';
import { useZoom } from './lib/prefs';
import type { PageTab } from './shell/ComponentTabs';
import { EntryPage } from './shell/EntryPage';
import { Sidebar } from './shell/Sidebar';
import { TopBar } from './shell/TopBar';

/* 展示页的骨架：顶栏，下面是当前这一页。
   - 条目页（一个条目一页）：左边一列全部条目，右边是这一页；
   - 首页（#home，不带地址、不认识的地址也到这里）：整宽，没有左边那一列，不是条目。
   内容放在 .sc-body 这一层容器里（缩放作用在它身上，顶栏不缩）；它后面有一层 .sc-sky：背景星空的画布（库的 @luoli/ui/fx）；
   最上面有一层 .sc-fx：整屏星尘的画布，首页、「星尘」一页的迸发、汇聚、消散画在上面。
   外壳是近黑的，背景星空平时藏着、并且停住（省得白画）；只有「背景星空」那一页（#sky）把它露出来、放开 */
const SKY_PAGE = 'sky';

export function App() {
  const route = useHashRoute([...ENTRY_IDS, HOME], HOME);
  const zoom = useZoom();
  /* 首页不是条目，找不到条目就是首页 */
  const entry = ENTRIES.find((e) => e.id === route);
  const duration = useToastDuration();
  const toasterOn = useToasterOn();
  /* 基础控件各页共用的「舞台的底」：换页以后还是选的那个，所以记在这一层 */
  const [stage, setStage] = useState<StageKind>('lit');
  /* 有页面定义的组件页的标签（预览、代码、全部状态）：换到别的有定义的页停在同一个标签，所以也记在这一层；只记在页面的状态里 */
  const [tab, setTab] = useState<PageTab>('preview');
  useEffect(() => {
    document.title = `${entry?.title ?? '首页'} · @luoli/ui`;
    window.scrollTo(0, 0);
  }, [entry]);
  const skyRef = useRef<HTMLCanvasElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    startSky(skyRef.current!);
    startFx(fxRef.current!);
    /* 窗口大小变了：停 140 毫秒再通知（和面板一样） */
    let t: ReturnType<typeof setTimeout>;
    const on = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        sky.size();
        fx.size();
      }, 140);
    };
    window.addEventListener('resize', on);
    return () => {
      window.removeEventListener('resize', on);
      clearTimeout(t);
    };
  }, []);
  /* 星空停住与否跟着「在不在背景星空那一页」走：进去就放开，出来就停住。
     那一页里的块有自己的开关（sky.hold），块每次挂上都是「没停」，和进来时放开的状态一致，所以两边不会打架 */
  const onSky = entry?.id === SKY_PAGE;
  useEffect(() => {
    sky.hold(!onSky);
  }, [onSky]);
  return (
    <TooltipProvider>
      <div className="sc-app" style={{ '--sc-zoom': zoom }}>
        <canvas
          className="sc-sky"
          id="sc-sky"
          data-on={onSky ? '' : undefined}
          ref={skyRef}
          aria-hidden="true"
        />
        <canvas className="sc-fx" id="sc-fx" ref={fxRef} aria-hidden="true" />
        <TopBar entry={entry} />
        {entry ? (
          <div className="sc-body sp-shell" id="sc-body">
            <Sidebar current={entry.id} />
            <main
              className="sc-main sp-main"
              key={entry.id}
              data-section={sectionOf(entry)}
              data-entry={entry.id}
            >
              <EntryPage entry={entry} stage={stage} onStage={setStage} tab={tab} onTab={setTab} />
            </main>
          </div>
        ) : (
          <div className="sc-body sp-home-body" id="sc-body">
            <main
              className="sc-main sp-main sp-home-main"
              key={HOME}
              data-section={HOME}
              data-entry={HOME}
            >
              <Home />
            </main>
          </div>
        )}
        {toasterOn && <Toaster duration={duration} />}
      </div>
    </TooltipProvider>
  );
}
