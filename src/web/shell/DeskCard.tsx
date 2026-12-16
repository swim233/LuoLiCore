import { memo } from 'react';
import type { FocusEvent, MouseEvent as ReactMouseEvent } from 'react';
import { Count, IconButton, Title } from '@luoli/ui/controls';
import { IconMax } from '@luoli/ui/icons';
import { LitLayers } from '@luoli/ui/lit';
import { getDef, useWidgetRefresh } from '../state/desk';
import { activate, openFull } from '../state/actions';
import { setFace } from './faces';
import { litHandlers } from './lit';
import { litVarsOf } from './litVars';

/* 双击标题栏进全屏：点在标题栏里的钮、链接、输入框上不算（钮自己有用）。拖动、选了字不算 */
const HEAD_OWN =
  'button, a, input, textarea, select, label, summary, [role="button"], [role="switch"], [role="tab"], [data-no-open]';

/* 桌面上的一张卡片：.w 负责位置（格子，styles/desk.css）和光的颜色，.w-card 负责外观（光面，库的 .ll-lit，光和抖动两层由 <LitLayers /> 渲染，
   颜色和圆心来自部件的定义 def.lit）。标题栏（.dk-head：库的卡片标题，前面一个部件色的点）在上面，下面是部件的卡片（.dk-body 铺满）；四周的细线（.w-vig，库的 .ll-lit-line）盖在内容上面。
   鼠标移进、键盘焦点进卡片时入场（光涨开、亮边亮一档、卡片上移，处理函数挂在不动的 .w 上，不挂在 .w-card 上：入场时卡片上移 2 像素，
   鼠标停在卡片最下面那 1～2 像素时，卡片一上移鼠标就出去了，退场落回来又进来，来回抖；shell/lit.ts）。
   点卡片里任何地方都不进全屏，标题也不是按钮：进全屏靠标题栏最右边的「全屏」钮（在部件自己的钮后面，Tab 走得到、回车进全屏）和双击标题栏。 */
export const DeskCard = memo(function DeskCard({ id }: { id: string }) {
  const def = getDef(id)!;
  useWidgetRefresh(def);
  const lh = litHandlers();
  const Body = def.Card!;
  const sub = def.sub?.(false) ?? '';
  const open = () => openFull(id);
  const onHeadDoubleClick = (ev: ReactMouseEvent<HTMLElement>) => {
    if (ev.button !== 0 || (ev.target as Element).closest(HEAD_OWN)) return;
    window.getSelection()?.removeAllRanges();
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
      <div className="w-card ll-lit" ref={setFace(id, 'card')}>
        <LitLayers />
        <header className="dk-head" onDoubleClick={onHeadDoubleClick}>
          <Title level="card" as="h2">
            {def.name}
          </Title>
          {sub && <Count>{sub}</Count>}
          {def.headTag?.()}
          <div className="dk-btns">
            {def.headBtns?.()}
            <IconButton size="sm" edge="end" title="全屏" aria-label="全屏" onClick={open}>
              <IconMax />
            </IconButton>
          </div>
        </header>
        <div className="dk-body">
          <Body handle={def._h!} />
        </div>
        <i className="w-vig ll-lit-line" aria-hidden="true" />
      </div>
    </section>
  );
});
