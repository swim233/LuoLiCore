import { memo, useEffect, useRef, useState } from 'react';
import type { FocusEvent, MouseEvent, PointerEvent } from 'react';
import { Catch, ErrorBoundary, windowText } from '../components/ErrorBoundary';
import { landedIn } from '../lib/landed-in';
import { popOpen } from '../lib/layers';
import { activate, closeFull, hasLanded, justOpened } from '../state/actions';
import { CARD_IDS, getDef, useDesk } from '../state/desk';
import { ConvFilter } from '../widgets/sessions/ConvFilter';
import { clearSearch } from '../widgets/sessions/list-filter';
import { SESSIONS_DEF } from '../widgets/sessions/Sessions';
import { SessionsInfo } from '../widgets/sessions/SessionsInfo';
import { SessionsList } from '../widgets/sessions/SessionsList';
import { SessionsSheet } from '../widgets/sessions/SessionsSheet';
import { ListHead } from './ListHead';
import { SideCard } from './SideCard';
import { chatRef } from './toast-place';
import { ViewLayer } from './ViewLayer';

/* 点在真正的空处：自己是块容器，不在控件里，也没有直接写着字。会话的行之间有 2 像素的缝，点到的是整个列表，要看高低：最后一行的底以下才算空 */
const isBlank = (e: PointerEvent | MouseEvent) => {
  if (!landedIn(e)) return false;
  const el = e.target as Element;
  const last = el.matches('[role="list"]')
    ? [...el.querySelectorAll('[role="listitem"]')].findLast(
        (r) => r.clientHeight > 0 && !r.hasAttribute('data-out'),
      )
    : null;
  if (last && e.clientY < last.getBoundingClientRect().bottom) return false;
  return (
    el.matches('div, header, nav, main') &&
    !el.closest(
      '.view, button, a, [role="button"], [role="tablist"], [role="listitem"], [role="alert"]',
    ) &&
    ![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue!.trim())
  );
};

/* 面板的版面：左列是会话的列表（一直在），中间是当前会话的对话，右列是三张卡片，或者换成当前会话的资料；整页盖在中间和右列上面。
   整页开着时中间和右列点不到、走不到（路上靠 data-under 挡着，停稳后 inert，state/actions.ts 写），停稳后藏起来（data-away，morph.ts 写）：用 visibility，版面还在，时间线不会量到 0、丢了位置。
   点整页外面真正的空处（窗口的边、左列里没有东西的地方）收回整页：点到字、图标、搜索框里、筛选几项和行之间的缝都不算；上面还开着菜单、下拉时这一下只收它们；长开的路上按下的不算，停稳以后才算（Esc 和叉路上也能收）。窗口窄于 1200 时整个横向滚动，不另排 */
const TEXT = windowText(SESSIONS_DEF);
/* 整页一开一收外壳就重新渲染。里面几块不拿外壳的东西，拦在这里：整条时间线、三张卡片都跟着渲染一遍的话，点下去到动起来要多等几毫秒 */
const Head = memo(ListHead);
const Filter = memo(ConvFilter);
const List = memo(SessionsList);
const Sheet = memo(SessionsSheet);
const View = memo(ViewLayer);
export function Shell() {
  const open = useDesk((s) => s.full !== null);
  /* 自己定了摆法的整页像对话框：左列也压在下面，点不到、走不到 */
  const modal = useDesk((s) => !!s.full && !!getDef(s.full.id)?.place);
  const downOutside = useRef(false);
  /* 库在 document 上一按下就收浮层，等事件传到这里已经看不出开过：在最前面记 */
  const hadPop = useRef(false);
  useEffect(() => {
    const note = () => (hadPop.current = popOpen());
    window.addEventListener('pointerdown', note, true);
    return () => window.removeEventListener('pointerdown', note, true);
  }, []);
  return (
    <div
      className="app"
      id="app"
      onPointerDown={(e) => (downOutside.current = hasLanded() && isBlank(e) && !hadPop.current)}
      onClick={(e) => {
        if (open && !justOpened(e) && downOutside.current && isBlank(e)) void closeFull();
      }}
    >
      <nav
        className="list"
        id="list"
        aria-label="会话"
        inert={modal}
        /* 焦点在左列里时，搜索框里有字的话 Esc 先清空它，这一次不再往上层走（boot.ts） */
        onKeyDown={(e) => {
          if (e.key === 'Escape' && clearSearch()) e.stopPropagation();
        }}
      >
        <div className="list-top">
          <Head />
          <Catch at="sessions-filter">
            <Filter />
          </Catch>
        </div>
        <ErrorBoundary
          at="sessions-list"
          kind="card"
          scope={() => document.getElementById('list')}
          {...TEXT}
        >
          <List />
        </ErrorBoundary>
      </nav>
      <main
        className="desk"
        id="desk"
        data-under={open ? '' : undefined}
        onFocusCapture={open ? toView : undefined}
      >
        <section
          className="sheet ll-face"
          id="sheet"
          ref={chatRef}
          data-id="sessions"
          aria-label="对话"
          tabIndex={-1}
          onFocus={() => activate('sessions')}
          onPointerDownCapture={() => activate('sessions')}
        >
          <ErrorBoundary
            at="sessions-sheet"
            kind="full"
            scope={() => document.getElementById('sheet')}
            {...TEXT}
          >
            <Sheet />
          </ErrorBoundary>
        </section>
        <Side />
      </main>
      <View />
    </div>
  );
}

/** 整页长开的路上 Shift+Tab 会走进下面：送回整页 */
function toView(e: FocusEvent) {
  e.stopPropagation();
  document.getElementById('view')?.focus({ preventScroll: true });
}

/** 资料滑走以后多久拿掉（毫秒），比 styles/shell.css 里 .pane 的过渡长一点 */
const PANE_MS = 460;

/* 右列：两层叠着左右滑。资料只在打开时挂上（挂上就要取记忆），滑走了再拿掉 */
const Side = memo(function Side() {
  const info = useDesk((s) => s.info);
  const [kept, setKept] = useState(info);
  useEffect(() => {
    if (info) {
      setKept(true);
      return;
    }
    const t = setTimeout(() => setKept(false), PANE_MS);
    return () => clearTimeout(t);
  }, [info]);
  return (
    <aside className="side" id="side" aria-label={info ? '会话资料' : '部件'}>
      <div className="pane" data-pane="cards" data-off={info ? '' : undefined} inert={info}>
        {CARD_IDS.map((id) => (
          <SideCard key={id} id={id} />
        ))}
      </div>
      {(info || kept) && (
        <div className="pane" data-pane="info" data-off={info ? undefined : ''} inert={!info}>
          <ErrorBoundary
            at="sessions-info"
            kind="card"
            scope={() => document.querySelector('[data-pane="info"]')}
            {...TEXT}
          >
            <SessionsInfo />
          </ErrorBoundary>
        </div>
      )}
    </aside>
  );
});
