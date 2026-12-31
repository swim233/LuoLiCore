import { useEffect, useState } from 'react';
import { Toaster, TooltipProvider } from '../src/overlay';
import type { StageKind } from './components/Stage';
import { ENTRIES, ENTRY_IDS, HOME, sectionOf } from './entries';
import { Home } from './home/Home';
import { useHashRoute } from './lib/hash';
import { useToasterOn } from './lib/overlay-prefs';
import { useZoom } from './lib/prefs';
import type { PageTab } from './shell/ComponentTabs';
import { EntryPage } from './shell/EntryPage';
import { Sidebar } from './shell/Sidebar';
import { TopBar } from './shell/TopBar';

/* 展示页的骨架：顶栏，下面是当前这一页。
   - 条目页（一个条目一页）：左边一列全部条目，右边是这一页；
   - 首页（#home，不带地址、不认识的地址也到这里）：整宽，没有左边那一列，不是条目。
   内容放在 .sc-body 这一层容器里（缩放作用在它身上，顶栏不缩） */

export function App() {
  const route = useHashRoute([...ENTRY_IDS, HOME], HOME);
  const zoom = useZoom();
  /* 首页不是条目，找不到条目就是首页 */
  const entry = ENTRIES.find((e) => e.id === route);
  const toasterOn = useToasterOn();
  /* 基础控件各页共用的「舞台的底」：换页以后还是选的那个，所以记在这一层 */
  const [stage, setStage] = useState<StageKind>('lit');
  /* 有页面定义的组件页的标签（预览、代码、全部状态）：换到别的有定义的页停在同一个标签，所以也记在这一层；只记在页面的状态里 */
  const [tab, setTab] = useState<PageTab>('preview');
  useEffect(() => {
    document.title = `${entry?.title ?? '首页'} · @luoli/ui`;
    window.scrollTo(0, 0);
  }, [entry]);
  return (
    <TooltipProvider>
      <div className="sc-app" style={{ '--sc-zoom': zoom }}>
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
        {toasterOn && <Toaster />}
      </div>
    </TooltipProvider>
  );
}
