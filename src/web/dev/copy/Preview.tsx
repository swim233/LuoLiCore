import { useEffect, useRef, useState } from 'react';
import { Button } from '@luoli/ui/controls';

/* 左边的面板：iframe 按整个窗口的宽高排版，再等比缩小放进左栏，换行、挤不挤和真的一样。
   收起编辑栏时左栏就是整个窗口，缩放自然是 1；iframe 一直是同一个元素，收起、展开不会重新载入 */

const windowSize = () => ({ w: window.innerWidth, h: window.innerHeight });

export function Preview({
  collapsed,
  root,
  onCollapse,
}: {
  collapsed: boolean;
  root: string;
  onCollapse: (collapsed: boolean) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [win, setWin] = useState(windowSize);
  const [space, setSpace] = useState(windowSize);
  useEffect(() => {
    const resize = () => setWin(windowSize());
    window.addEventListener('resize', resize);
    const watch = new ResizeObserver(([e]) =>
      setSpace({ w: e!.contentRect.width, h: e!.contentRect.height }),
    );
    watch.observe(stage.current!);
    return () => {
      window.removeEventListener('resize', resize);
      watch.disconnect();
    };
  }, []);
  const scale = Math.min(1, space.w / win.w, space.h / win.h);
  const reload = () => {
    const el = frame.current!;
    try {
      el.contentWindow!.location.reload();
    } catch {
      // 上一次没载入成功（服务停着时刷新过）：里面是浏览器的出错页，拿不到它的 location
      el.src = '/panel';
    }
  };
  return (
    <main className="cp-preview">
      {!collapsed && (
        <div className="cp-bar">
          <span className="cp-root" title={root}>
            {root}
          </span>
          <Button size="sm" onClick={reload}>
            刷新预览
          </Button>
          <Button size="sm" onClick={() => onCollapse(true)}>
            收起编辑栏
          </Button>
        </div>
      )}
      <div ref={stage} className="cp-stage">
        <div className="cp-fit" style={{ width: win.w * scale, height: win.h * scale }}>
          <iframe
            ref={frame}
            src="/panel"
            title="面板预览"
            style={{ width: win.w, height: win.h, transform: `scale(${scale})` }}
          />
        </div>
      </div>
      {collapsed && (
        <Button className="cp-expand" variant="glass" onClick={() => onCollapse(false)}>
          展开编辑栏
        </Button>
      )}
    </main>
  );
}
