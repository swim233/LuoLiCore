import { memo, useRef } from 'react';
import type { FocusEvent, MouseEvent as ReactMouseEvent } from 'react';
import { Count, Title } from '@luoli/ui/controls';
import { LitLayers } from '@luoli/ui/lit';
import { getDef, useWidgetRefresh } from '../state/desk';
import { activate, openFull } from '../state/actions';
import { setFace } from './faces';
import { litHandlers } from './lit';
import { litVarsOf } from './litVars';

/* 点卡片进全屏：点在按钮、链接、输入框、列表的行、菜单和浮层以外的地方（内容里写了 data-no-open 的也留给它自己）。按下和松开的位置差出 5 像素算拖动，选了字也不算。
   只认真的落在卡片 DOM 里面的点击：浮层（菜单、弹出框、确认框）用 portal 渲染到卡片外面时，React 的事件仍会冒泡到这里，那种点击不算点卡片 */
const OWN_CLICK =
  'button, a, input, textarea, select, label, summary, [role="button"], [role="slider"], [role="switch"], [role="tab"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="listbox"], [role="option"], [role="dialog"], [role="alertdialog"], [role="tooltip"], .ll-menu-pos, .ll-popover-pos, .ll-tip-pos, .ll-dialog-portal, [contenteditable="true"], [data-no-open]';

/* 桌面上的一张卡片：.w 负责位置（格子，styles/desk.css）和光的颜色，.w-card 负责外观（光面，库的 .ll-lit，光和抖动两层由 <LitLayers /> 渲染，
   颜色和圆心来自部件的定义 def.lit）。标题栏（.dk-head：库的卡片标题，前面一个部件色的点）在上面，下面是部件的卡片（.dk-body 铺满）；四周的细线（.w-vig，库的 .ll-lit-line）盖在内容上面。
   鼠标移进、键盘焦点进卡片时入场（光涨开、亮边亮一档、卡片上移，处理函数挂在不动的 .w 上，不挂在 .w-card 上：入场时卡片上移 2 像素，
   鼠标停在卡片最下面那 1～2 像素时，卡片一上移鼠标就出去了，退场落回来又进来，来回抖；shell/lit.ts）。
   点卡片、按标题（标题是按钮，Tab 能走到、回车进全屏）都进这张卡片的全屏。 */
export const DeskCard = memo(function DeskCard({ id }: { id: string }) {
  const def = getDef(id)!;
  useWidgetRefresh(def);
  const lh = litHandlers();
  const downAt = useRef<[number, number] | null>(null);
  const Body = def.Card!;
  const sub = def.sub?.(false) ?? '';
  const open = () => {
    def.beforeCardOpen?.();
    openFull(id);
  };
  const onClick = (ev: ReactMouseEvent<HTMLElement>) => {
    if (ev.button !== 0 || !ev.currentTarget.contains(ev.target as Node)) return;
    if ((ev.target as Element).closest(OWN_CLICK)) return;
    const d = downAt.current;
    if (d && Math.hypot(ev.clientX - d[0], ev.clientY - d[1]) > 5) return;
    if (window.getSelection()?.toString()) return;
    open();
  };
  return (
    <section
      ref={setFace(id, 'wrap')}
      className="w"
      data-id={id}
      aria-label={def.name}
      style={litVarsOf(def)}
      onPointerDownCapture={() => activate(id)}
      onFocus={(ev: FocusEvent<HTMLElement>) => {
        activate(id);
        lh.onFocus(ev);
      }}
      onBlur={lh.onBlur}
      onPointerEnter={lh.onPointerEnter}
      onPointerMove={lh.onPointerMove}
      onPointerLeave={lh.onPointerLeave}
    >
      <div
        className="w-card ll-lit"
        ref={setFace(id, 'card')}
        onPointerDown={(ev) => {
          downAt.current = [ev.clientX, ev.clientY];
        }}
        onClick={onClick}
      >
        <LitLayers />
        <header className="dk-head">
          <Title level="card" as="h2">
            <button type="button" className="dk-title-btn" onClick={open}>
              {def.name}
            </button>
          </Title>
          {sub && <Count>{sub}</Count>}
          {def.headTag?.()}
          {def.headBtns && <div className="dk-btns">{def.headBtns()}</div>}
        </header>
        <div className="dk-body">
          <Body handle={def._h!} />
        </div>
        <i className="w-vig ll-lit-line" aria-hidden="true" />
      </div>
    </section>
  );
});
