import type { MouseEvent } from 'react';
import { Catch, ErrorBoundary, quietly, windowText } from '../components/ErrorBoundary';
import { landedIn } from '../lib/landed-in';
import { activate, openFull } from '../state/actions';
import { getDef, useWidgetRefresh } from '../state/desk';

/** 卡片里自己有用处的东西：点它们不展开整页 */
const OWN = 'button, a, input, select, textarea, summary, [role="button"], [tabindex]';

/* 右列的一张卡片：上面一行是名字、小字和部件自己的钮，下面是部件的内容。点卡片的空处、名字、斜箭头都展开成整页；里面能点的东西各管各的。
   整页从这张卡片长出来（shell/morph.ts）：data-src 是起点，里面写着 data-fly、data-plot 的飞到整页里同名的位置；整页开着时这张卡片空出来（data-away）。
   键盘走到的是名字（一个按钮），不是整张卡片：里面还有别的钮，按钮不能套按钮 */
export function SideCard({ id }: { id: string }) {
  const def = getDef(id)!;
  useWidgetRefresh(def);
  const Body = def.Card!;
  const sub = quietly(() => def.sub?.(false) ?? '', '');
  const onClick = (e: MouseEvent<HTMLElement>) => {
    const own = (e.target as Element).closest(OWN);
    if (!landedIn(e) || (own && e.currentTarget.contains(own))) return;
    if (String(getSelection())) return;
    openFull(id);
  };
  return (
    <section
      className="card ll-face"
      data-src={id}
      data-card={id}
      aria-label={def.name}
      onClick={onClick}
      onFocus={() => activate(id)}
      onPointerDownCapture={() => activate(id)}
    >
      <header className="card-hd">
        <h2 className="card-t">
          <button
            type="button"
            className="card-open"
            aria-label={`展开${def.name}`}
            onClick={() => openFull(id)}
          >
            <span data-fly="title">{def.name}</span>
          </button>
        </h2>
        <Catch at={`${id}-tag`}>{quietly(() => def.headTag?.() ?? null, null)}</Catch>
        <span className="card-sub">{sub}</span>
        <div className="card-btns">
          <Catch at={`${id}-btns`}>{quietly(() => def.headBtns?.() ?? null, null)}</Catch>
        </div>
        <svg className="card-xp" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5 3.5h7.5V11M12 4 4 12" />
        </svg>
      </header>
      <div className="card-body">
        <ErrorBoundary
          at={`${id}-card`}
          kind="card"
          scope={() => document.querySelector(`[data-card="${id}"]`)}
          {...windowText(def)}
        >
          <Body handle={def._h!} />
        </ErrorBoundary>
      </div>
    </section>
  );
}
