import { AccentProvider } from '@luoli/ui/accent';
import { ImageViewer } from '@luoli/ui/overlay';
import { useStore } from '@luoli/ui/store';
import { closeViewer, setViewerIndex, useViewerItems, viewer, viewerPrefs } from '../model/viewer';
import { Catch } from './ErrorBoundary';

/* 看图层的宿主：整个页面一个，挂在最外面（盖住顶栏）。点开气泡里的图时 model/viewer.ts 的 openViewer 把整组图交进来，这里把它交给库的 ImageViewer。
   强调色、状态色取点开它的那个窗口的（点开时记下，这里用 AccentProvider 交给库）。复制图片钮是偏好（viewerPrefs，开发模式的演示控制面板里能换）。
   关了的动画走完以后库自己卸掉里面的东西，这里不管。
   出错时只收起看图层，下次点开重新画。 */
export function ViewerHost() {
  const open = useStore(viewer, (v) => v.open);
  return (
    <Catch at="viewer" resetKey={open} onError={closeViewer}>
      <Viewer />
    </Catch>
  );
}
function Viewer() {
  const s = useStore(viewer, (v) => v);
  const prefs = useStore(viewerPrefs, (p) => p);
  const items = useViewerItems();
  if (!items.length) return null;
  return (
    <AccentProvider value={s.accent}>
      <ImageViewer
        open={s.open}
        onOpenChange={(open) => {
          if (!open) closeViewer();
        }}
        items={items}
        index={s.index}
        onIndexChange={setViewerIndex}
        getThumb={s.getThumb ?? undefined}
        copyImage={prefs.copyImage ? undefined : false}
      />
    </AccentProvider>
  );
}
