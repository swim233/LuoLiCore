import { memo, useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { motion } from 'motion/react';
import { LitLayers } from '@luoli/ui/lit';
import { SLOW } from '../lib/debug';
import { desk, getDef, hueOf, useDesk, useWidgetRefresh } from '../state/desk';
import { expand, hideWidget } from '../state/actions';
import { setFace } from './faces';
import { dragStart, wasDragged } from './drag';
import { litHandlers } from './lit';

/* 胶囊（缩略）：光面（库的 .ll-lit，全圆角）。前面是一颗部件色的点、部件名、缩略文字；
   光的颜色取自部件的定义，位置、大小在 app.css 的「胶囊」一节；鼠标移上去、键盘焦点在上面时入场（处理函数挂在不动的 .cap-wrap 上，shell/lit.ts） */
export const Cap = memo(function Cap({ id }: { id: string }) {
  const def = getDef(id)!;
  useWidgetRefresh(def);
  const flip = useDesk((s) => s.flip);
  const ad = useDesk((s) => s.stagger[id]);
  const textRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const wrapRef = useRef<HTMLElement | null>(null);
  const thumb = def.thumb?.();
  useLayoutEffect(() => {
    if (btnRef.current && textRef.current)
      btnRef.current.setAttribute(
        'aria-label',
        `${def.name}：${textRef.current.textContent}。单击展开`,
      );
  });
  return (
    <motion.div
      ref={(el) => {
        wrapRef.current = el;
        setFace(id, 'cap')(el);
      }}
      layout="position"
      transition={{ layout: { duration: flip.dur * SLOW, ease: flip.ease } }}
      /* 让位动画走的时候带 data-flip，will-change: transform 只在这时才有（app.css 末尾；同桌面卡片） */
      onLayoutAnimationStart={() => wrapRef.current?.setAttribute('data-flip', '')}
      onLayoutAnimationComplete={() => wrapRef.current?.removeAttribute('data-flip')}
      className="cap-wrap"
      data-id={id}
      style={ad != null ? ({ '--ad': ad + 'ms' } as CSSProperties) : undefined}
      {...litHandlers()}
    >
      <button
        ref={(el) => {
          btnRef.current = el;
          setFace(id, 'capBtn')(el);
        }}
        className="cap ll-lit"
        data-shape="pill"
        data-lit-still=""
        style={{ '--ll-lit-hue': hueOf(def) } as CSSProperties}
        type="button"
        title="单击展开"
        onClick={() => {
          if (desk.get().arranging || wasDragged()) return;
          expand(id);
        }}
        onPointerDown={(ev) => {
          dragStart(ev, id, 'cap');
        }}
      >
        <LitLayers />
        <i className="w-dot" aria-hidden="true" />
        <span className="cap-name">{def.name}</span>
        <span className="cap-text" ref={textRef}>
          {thumb}
        </span>
        <i className="ll-lit-line" aria-hidden="true" />
      </button>
      <button
        className="cap-x"
        type="button"
        title="收进收纳盒"
        aria-label={'把' + def.name + '收进收纳盒'}
        onClick={() => hideWidget(id)}
      >
        ×
      </button>
    </motion.div>
  );
});
