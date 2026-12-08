import { MorphHost } from './morph';
import { useDefsRev, useDesk } from '../state/desk';
import { fsPointer } from '../state/actions';
import { WidgetWindow } from './WidgetWindow';

/* 全屏：接近全屏的窗口，后面的桌面变暗、变模糊；切换部件靠顶栏中间的标签条（shell/TopTabs.tsx，在顶栏里，盖在这一层上面）。
   层次：暗层（固定半径的背景模糊，只动透明度）< 形变层（窗口外框 + 旧内容）< 窗口（新内容）。
   不要给 .fs 或它的祖先加 opacity / filter / will-change：那样暗层的 backdrop-filter 就看不到后面的桌面了 */
export function FullscreenLayer() {
  useDefsRev();
  const wins = useDesk((s) => s.fsWins);
  useDesk((s) => s.layout);
  if (!wins.length) return null;
  return (
    <div
      className="fs"
      id="fs"
      onPointerDown={(e) => fsPointer.down(e.nativeEvent)}
      onPointerUp={(e) => fsPointer.up(e.nativeEvent)}
      onPointerCancel={() => fsPointer.cancel()}
    >
      {/* 触屏：让暗层也算「可以点的地方」，免得点在边距上被浏览器的触点校正挪到旁边的窗口内容上 */}
      <div className="fs-dim" id="fs-dim" onClick={() => {}} />
      <div className="fs-morph" id="fs-morph" aria-hidden="true">
        <MorphHost host="fs" />
      </div>
      <div className="fs-win" id="fs-win" role="dialog" aria-label="全屏部件" tabIndex={-1}>
        <div className="fs-stage" id="fs-stage">
          {wins.map((w) => (
            <WidgetWindow
              key={w.key}
              id={w.id}
              variant="full"
              cols={1}
              winKey={w.key}
              params={w.params}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
