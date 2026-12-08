import { memo } from 'react';
import { IconButton } from '@luoli/ui/controls';
import { IconRestore } from '@luoli/ui/icons';
import { LitLayers } from '@luoli/ui/lit';
import { getDef, useWidgetRefresh } from '../state/desk';
import { activate, closeFull } from '../state/actions';
import { fsFace } from './faces';
import { litVarsOf } from './litVars';
import type { FullParams } from '../widgets/types';

interface Props {
  id: string;
  winKey: number;
  params: FullParams;
}

/* 全屏的窗口：光面（库的 .ll-lit，光和抖动两层由 <LitLayers /> 渲染，颜色和圆心来自部件的定义 def.lit，光按窗口放大，见 app.css 的 --ll-lit-scale），
   没有入场、退场。部件的内容（.w-body，里面是窗格）铺满整块，标题栏（.w-head）浮在最上面，右边只有「还原」；
   四周的细线（.w-vig，库的 .ll-lit-line）画在窗格的模糊上面、浮层下面，不跟着被糊开（层次见 @luoli/ui 的 scroll/pane.css、Pane.tsx）。
   桌面上的卡片是另一个组件（DeskCard.tsx） */
export const WidgetWindow = memo(function WidgetWindow({ id, winKey, params }: Props) {
  const def = getDef(id)!;
  useWidgetRefresh(def);
  const sub = def.sub ? def.sub(true) : '';
  return (
    <section
      className="w is-full"
      data-id={id}
      data-key={winKey}
      aria-label={def.name + '（全屏）'}
      onPointerDownCapture={() => activate(id)}
      onFocus={() => activate(id)}
    >
      <div
        className="w-card ll-lit"
        ref={(el) => {
          fsFace.card = el;
        }}
        style={litVarsOf(def)}
      >
        <LitLayers />
        <header
          className="w-head"
          onDoubleClick={(ev) => {
            if (!(ev.target as Element).closest('.w-btns')) void closeFull();
          }}
        >
          <i className="w-dot" aria-hidden="true" />
          <h2 className="w-title">{def.name}</h2>
          <span className="w-sub">{sub}</span>
          <div className="w-btns">
            <IconButton
              title="还原（双击标题栏、按 Esc 或点窗口外面）"
              aria-label="还原"
              onClick={() => void closeFull()}
            >
              <IconRestore />
            </IconButton>
          </div>
        </header>
        <div className="w-body">
          <def.View params={params} handle={def._h!} />
        </div>
        <i className="w-vig ll-lit-line" aria-hidden="true" />
      </div>
    </section>
  );
});
