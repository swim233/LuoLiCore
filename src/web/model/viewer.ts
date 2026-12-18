import type { Accent } from '@luoli/ui/accent';
import type { ViewerImage } from '@luoli/ui/overlay';
import { createStore, useStore } from '@luoli/ui/store';
import { useMemo } from 'react';
import type { ImageDescriptionEvent } from '../../server/types';
import { settleDetail, settleEntry, sizeLine } from './detail-rules';
import type { DetailEntry } from './detail-rules';
import { boundApi } from './sync';
import { closeProfile } from './profile';

/* 看图层的数据层：现在开着没有、看的是哪一组的哪一张、各张图的详情（大小、描述）。
   - 点开一张图（openViewer）：整组图是气泡那边交来的（widgets/sessions 里 model/open-image.ts 算好的 ViewerSource），点的是第几张；
     打开的同时取这一张和前后两张的详情（GET /api/images/:name），翻页时再取新露出来的；
   - 详情：大小、宽高、描述。取回来的放在表里，每次打开看图层重新取一遍（描述可能这期间写好了）；取失败的这一项没有大小和描述，别的照常；
   - SSE 的 image-description 事件：这一次打开里取过的图就换上新的描述（看图层开着时当场换），没取过的不管；事件没带描述就是此刻没有描述，看图层收起描述那一块；
   - 偏好（复制图片钮）：开发模式的演示控制面板里能换；
   - 开着看图层时不出资料卡（打开时收起开着的）。 */

/** 交给看图层的一张图的底子：不含要从接口取的两样（大小、描述）。name 是文件存储里的名字，取详情要用；不是文件存储的图是 null */
export interface ViewerSource {
  image: ViewerImage;
  name: string | null;
}

interface ViewerState {
  open: boolean;
  sources: ViewerSource[];
  index: number;
  getThumb: ((index: number) => HTMLElement | null) | null;
  accent: Accent | null;
}

export const viewer = createStore<ViewerState>({
  open: false,
  sources: [],
  index: 0,
  getThumb: null,
  accent: null,
});

/** 偏好：复制图片钮（false 是当作浏览器不支持、不出这个钮，演示用；true 是看浏览器能不能写剪贴板） */
export const viewerPrefs = createStore<{ copyImage: boolean }>({ copyImage: true });

/** 各张图的详情：文件存储里的名字 → 状态 */
const details = createStore<{ map: Record<string, DetailEntry> }>({ map: {} });

/** 这一次打开里已经取过（或在取）的名字：每次打开重新来 */
let fetched = new Set<string>();
/** 这一次打开以来收到的 image-description 事件：取详情的请求和事件谁先到不一定，描述以事件为准（settleDetail） */
let described = new Map<string, ImageDescriptionEvent>();

function loadDetail(name: string) {
  if (fetched.has(name)) return;
  fetched.add(name);
  const prev = details.get().map[name]?.detail;
  details.set((s) => ({ map: { ...s.map, [name]: { state: 'loading', detail: prev } } }));
  boundApi()
    .imageDetail(name)
    .then(
      (got) => {
        const detail = settleDetail(got, described.get(name));
        details.set((s) => ({ map: { ...s.map, [name]: { state: 'ok', detail } } }));
      },
      () => {
        details.set((s) => ({
          map: { ...s.map, [name]: { state: 'error', detail: s.map[name]?.detail } },
        }));
      },
    );
}

/** 这一张和前后各一张的详情 */
function loadAround(index: number) {
  const { sources } = viewer.get();
  for (const i of [index, index + 1, index - 1]) {
    const name = sources[i]?.name;
    if (name) loadDetail(name);
  }
}

export function openViewer(req: {
  sources: ViewerSource[];
  index: number;
  getThumb: (index: number) => HTMLElement | null;
  accent: Accent | null;
}) {
  if (!req.sources.length) return;
  fetched = new Set();
  described = new Map();
  closeProfile();
  viewer.set({
    open: true,
    sources: req.sources,
    index: Math.min(Math.max(req.index, 0), req.sources.length - 1),
    getThumb: req.getThumb,
    accent: req.accent,
  });
  loadAround(viewer.get().index);
}

export function closeViewer() {
  if (viewer.get().open) viewer.set({ open: false });
}

export function setViewerIndex(index: number) {
  const { sources } = viewer.get();
  if (index < 0 || index >= sources.length) return;
  viewer.set({ index });
  loadAround(index);
}

/** SSE 的 image-description 事件：这一次打开里取过的图换上新的描述，事件没带描述就收起描述；取详情的请求还在路上的、取失败的也一样（在路上的，取回来以后再按它盖过） */
export function applyImageDescription(ev: ImageDescriptionEvent) {
  if (!fetched.has(ev.name)) return;
  described.set(ev.name, ev);
  const cur = details.get().map[ev.name];
  if (!cur) return;
  details.set((s) => ({ map: { ...s.map, [ev.name]: settleEntry(cur, ev) } }));
}

/** 看图层显示的图：底子加上取回来的大小、描述；还在取（或取失败）时，这次打开之前取过的详情先顶着，没有就只有底子里的尺寸 */
export function mergeDetail(src: ViewerSource, entry: DetailEntry | undefined): ViewerImage {
  const d = entry?.detail;
  const img = src.image;
  const meta = sizeLine(
    d?.width ?? img.width,
    d?.height ?? img.height,
    d && d.bytes > 0 ? d.bytes : undefined,
  );
  return {
    ...img,
    ...(meta ? { meta } : {}),
    ...(d?.description ? { description: d.description } : {}),
  };
}

/** 看图层的各张图（底子合上详情） */
export function useViewerItems(): ViewerImage[] {
  const sources = useStore(viewer, (s) => s.sources);
  const map = useStore(details, (s) => s.map);
  return useMemo(
    () => sources.map((s) => mergeDetail(s, s.name ? map[s.name] : undefined)),
    [sources, map],
  );
}

/** 开发模式的演示控制面板用：清掉取回来的详情（换了描述的演示状态以后重新取） */
export function resetDetails() {
  details.set({ map: {} });
}
