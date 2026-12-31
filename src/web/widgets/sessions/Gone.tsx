import type { ReactNode } from 'react';
import { Chevron } from '@luoli/ui/controls';
import type { GoneText } from './gone-rules';

/* 移出了上下文的消息的两个零件：收成的那一行，和消息本身外面那层。样式在 styles/gone.css */

/** 消息本身的那一层：移出、点开、收回时高度和淡入淡出都在样式里，换的只是外面 .tl-it 的属性 */
export function GoneFold({ shut, children }: { shut: boolean; children: ReactNode }) {
  return (
    <div className="gi-fold" inert={shut}>
      {children}
    </div>
  );
}

/** 收成的那一行，和事件的一行同一个样子（.evr）。移出过的那几条上面一直放着，不占高度，不露出来时看不见：出现、消失才能过渡。
    on：露出来 */
export function GoneLine({
  text,
  on,
  open,
  onToggle,
}: {
  text: GoneText | undefined;
  on: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="gl" data-on={on ? '' : undefined} inert={!on}>
      <button type="button" className="evr" aria-expanded={open} onClick={onToggle}>
        <span className="gl-text">
          {text?.name && <span className="gl-name">{text.name}</span>}
          <span className="gl-what">{text?.text}</span>
        </span>
        <Chevron edge="end" />
      </button>
    </div>
  );
}
