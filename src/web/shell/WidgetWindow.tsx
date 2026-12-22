import { memo } from 'react';
import { ACCENT_SCOPE, AccentProvider, accentStyle } from '@luoli/ui/accent';
import { IconButton } from '@luoli/ui/controls';
import { IconRestore } from '@luoli/ui/icons';
import { LitLayers } from '@luoli/ui/lit';
import { Window } from '@luoli/ui/layout';
import { getDef, useWidgetRefresh } from '../state/desk';
import { activate, closeFull } from '../state/actions';
import { winAccent } from '../state/win-colors';
import { fsFace } from './faces';
import { litVarsOf } from './litVars';
import { ErrorBoundary, quietly, windowText } from '../components/ErrorBoundary';
import type { FullParams } from '../widgets/types';

interface Props {
  id: string;
  winKey: number;
  params: FullParams;
}

/* 全屏的窗口：外框是光面（库的 .ll-lit，光和抖动两层由 <LitLayers /> 渲染，颜色和圆心来自部件的定义 def.lit，光按窗口放大，见 app.css 的 --ll-lit-scale），
   由这里画（形变要动它），没有入场、退场；里面是库的窗口（Window bare：只管标题栏和栏的排法）：标题栏是真的一行（高 48，「● 名字 计数」，右边只有「还原」），
   下面是部件的内容（.w-view）。五个全屏都走这一个接法：部件的内容直接是几栏（库的 Col）。
   四周的细线（.w-vig，库的 .ll-lit-line）盖在内容上面。整个窗口用部件自己的强调色和状态色（.w-card 上的类和变量，里面的东西继承；浮层经 AccentProvider 取同样的颜色，
   见 state/win-colors.ts）。桌面上的卡片是另一个组件（DeskCard.tsx） */
export const WidgetWindow = memo(function WidgetWindow({ id, winKey, params }: Props) {
  const def = getDef(id)!;
  useWidgetRefresh(def);
  const sub = quietly(() => def.sub?.(true) ?? '', '');
  const accent = winAccent(def.id, def.lit.hue);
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
        className={`w-card ll-lit ${ACCENT_SCOPE}`}
        ref={(el) => {
          fsFace.card = el;
        }}
        style={{ ...litVarsOf(def), ...accentStyle(accent) }}
      >
        <LitLayers />
        <AccentProvider value={accent}>
          <Window
            bare
            title={def.name}
            count={sub || undefined}
            actions={
              <IconButton
                edge="end"
                title="还原（双击标题栏、按 Esc 或点窗口外面）"
                aria-label="还原"
                onClick={() => void closeFull()}
              >
                <IconRestore />
              </IconButton>
            }
            onDoubleClick={(ev) => {
              const t = ev.target as Element;
              if (t.closest('.ll-win-head') && !t.closest('.ll-win-actions')) void closeFull();
            }}
          >
            <div className="w-view">
              <ErrorBoundary
                at={`${id}-full`}
                kind="full"
                {...windowText(def)}
                scope={() => document.getElementById('fs-win')}
              >
                <def.View params={params} handle={def._h!} />
              </ErrorBoundary>
            </div>
          </Window>
        </AccentProvider>
        <i className="w-vig ll-lit-line" aria-hidden="true" />
      </div>
    </section>
  );
});
