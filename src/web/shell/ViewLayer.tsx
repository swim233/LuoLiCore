import { useState } from 'react';
import type { MouseEvent } from 'react';
import { IconButton, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { IconX } from '@luoli/ui/icons';
import { ErrorBoundary, windowText } from '../components/ErrorBoundary';
import { landedIn } from '../lib/landed-in';
import { closeFull, endStreak, justOpened, openFull } from '../state/actions';
import { CARD_IDS, desk, getDef, useDesk } from '../state/desk';

/* 整页：此刻、数据统计、任务从右列的卡片长出来，设置从左列的齿轮长出来，盖住中间的对话和右列，左列照常能用。
   外框、底色层、内容层、头、最上面放副本的一层都在这里，怎么动在 shell/morph.ts（它直接写这些元素的行内样式）。
   所以这里只写内容层挂上那一刻的大小，以后不变：页面第一次渲染就是最后的大小，useLayoutEffect 里量得准。
   切换时旧的内容留着淡出，走完由 state/actions.ts 拿掉；头只有一份，标签条里的焦点不丢。
   收回去的半路上（full 已经是空的）点外框就掉头再展开；双击「收起」的第二下也落在外框上，它和收起是同一串连击，不算 */
export function ViewLayer() {
  const views = useDesk((s) => s.views);
  const full = useDesk((s) => s.full);
  const cur = views.at(-1);
  if (!cur) return null;
  const def = getDef(cur.id)!;
  /* 双击卡片的第二下会落在刚长出来的整页上，不算数（justOpened）。
     detail 是 0 的不是鼠标点的：方向键走到标签时库替它点一下（Tabs.tsx），吞了的话焦点和页面就对不上 */
  const early = (e: MouseEvent) => {
    if (e.type === 'mousedown' && e.detail < 2) endStreak();
    if (!justOpened(e) || (e.type === 'click' && e.detail === 0)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <>
      <div
        id="view-dim"
        className="view-dim"
        data-on={full && def.place ? '' : undefined}
        aria-hidden="true"
      />
      <div
        id="view"
        className="view ll-face"
        role="dialog"
        aria-label={def.name}
        tabIndex={-1}
        onPointerDownCapture={early}
        onMouseDownCapture={early}
        onClickCapture={early}
        onDoubleClickCapture={early}
        onClick={(e) => !full && e.detail < 2 && landedIn(e) && openFull(cur.id)}
      >
        <i id="view-tint" className="view-tint" aria-hidden="true" />
        {/* 头盖在内容上面，写在前面是为了 Tab 先走到标签条 */}
        <ViewHead id={cur.id} inert={!full} />
        {views.map((v) => {
          const d = getDef(v.id)!;
          const View = d.View!;
          return (
            <div
              key={v.key}
              className="view-in"
              data-key={v.key}
              data-id={v.id}
              style={v.size}
              inert={!full || v !== cur}
            >
              <ErrorBoundary
                at={`${v.id}-full`}
                kind="full"
                scope={() => document.getElementById('view')}
                {...windowText(d)}
              >
                <View params={v.params} handle={d._h!} />
              </ErrorBoundary>
            </div>
          );
        })}
        <div id="view-fx" className="view-fx" aria-hidden="true" />
      </div>
    </>
  );
}

/* 头里的字挂上的那一刻，是不是从别的整页换来的（旧的那份还在淡出）。只看那一刻：旧的拿掉以后不变，淡到一半才不会断 */
const useSwapped = () => useState(() => desk.get().views.length > 1)[0] || undefined;
function Names({ id }: { id: string }) {
  return (
    <Tabs data-swapped={useSwapped()} value={id} onValueChange={(v) => openFull(String(v))}>
      <TabList variant="title" aria-label="切换部件" activateOnFocus>
        {CARD_IDS.map((k) => (
          <Tab key={k} value={k} data-fly={k === id ? 'title' : undefined}>
            {getDef(k)!.name}
          </Tab>
        ))}
      </TabList>
    </Tabs>
  );
}
function Name({ id }: { id: string }) {
  return (
    <h2 data-swapped={useSwapped()} className="vh-t">
      {getDef(id)!.name}
    </h2>
  );
}

/* 整页的头：标签条（此刻、数据统计、任务，方向键走到就换过去，见库的 Tabs）；设置只有自己的名字。双击空处收回去 */
function ViewHead({ id, inert }: { id: string; inert: boolean }) {
  const onDoubleClick = (e: MouseEvent) => {
    if (!(e.target as Element).closest('button')) void closeFull();
  };
  const inTabs = (CARD_IDS as readonly string[]).includes(id);
  return (
    <header id="view-head" className="vh" inert={inert} onDoubleClick={onDoubleClick}>
      {inTabs ? <Names key="tabs" id={id} /> : <Name key={id} id={id} />}
      <IconButton
        size="lg"
        edge="end"
        className="vh-x"
        aria-label="收起"
        title="收起"
        onClick={() => void closeFull()}
      >
        <IconX />
      </IconButton>
    </header>
  );
}
