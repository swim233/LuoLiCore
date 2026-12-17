import { useLayoutEffect, useRef } from 'react';
import { Tab, TabList, Tabs } from '@luoli/ui/controls';
import { Badge } from '../components/Badge';
import { getDef, useDesk } from '../state/desk';
import { openFull } from '../state/actions';
import { topBarBg } from '../state/win-colors';

/* 顶栏中间的标签条：开着任意一个全屏时出现，固定四个标签（此刻、会话、今日概况、任务），带图标（此刻的是徽记）；选中的是正开着的那个，点别的换过去。
   开着「设置」的全屏时四个都不选中。用库的 Tabs（药丸，32 高）：方向键走到就选中（activateOnFocus；Tab 键把焦点带进标签条不选中，所以设置开着、四个都没选中时 Tab 到第一个标签也不会把设置换掉），只有选中的在 Tab 键的顺序里（一个都没选中时：新页面是第一个，选过之后是上次选中的那个）。
   - 出现、消失：整条淡入淡出加上下挪几像素（styles/top.css 的 .top-tabs[data-on]），CSS 过渡，反复开关能中途反向；没有全屏时整条 visibility: hidden，
     不在 Tab 顺序里、点不到；
   - 选中的那一块（.top-slider，选中的底）从一个标签滑到另一个：位置、宽度由这里量出来写成 --sl-x、--sl-w，样式里 transform 和 width 走过渡。
     底的颜色是由选中那个标签的部件色算出来的（--sl-bg，同样在这里写；算法在 state/win-colors.ts：蓝系另取一个亮一些的实色，别的掺在透明上），滑动的同样时间里渐变过去；没有选中的标签时它淡出去，颜色留在原来的，不乱跳；
     从没有到有时直接出现在那个标签上（不从别处滑来，data-snap 那一帧位置不过渡）。关了动画时全部直接到位（样式里 :root.still）；
   - 中线始终在页面正中：位置由样式定（.top-mid 铺满整个顶栏、居中），不跟着左边状态钮的宽度走。 */
const TABS = ['now', 'sessions', 'today', 'tasks'];
export function TopTabs() {
  const cur = useDesk((s) => s.full?.id ?? null);
  const on = useDesk((s) => !!s.full);
  const value = cur && TABS.includes(cur) ? cur : null;
  const listRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const sl = sliderRef.current;
    if (!list || !sl) return;
    const place = () => {
      const t = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!t) {
        sl.removeAttribute('data-on');
        return;
      }
      const was = sl.hasAttribute('data-on');
      if (!was) {
        sl.setAttribute('data-snap', '');
        requestAnimationFrame(() => requestAnimationFrame(() => sl.removeAttribute('data-snap')));
      }
      sl.style.setProperty('--sl-x', t.offsetLeft + 'px');
      sl.style.setProperty('--sl-w', t.offsetWidth + 'px');
      const hue = value ? getDef(value)?.lit.hue : undefined;
      const bg = hue ? topBarBg(hue) : undefined;
      if (bg) sl.style.setProperty('--sl-bg', bg);
      else sl.style.removeProperty('--sl-bg');
      sl.setAttribute('data-on', '');
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(list);
    return () => ro.disconnect();
  }, [value]);
  return (
    <div className="top-mid">
      <Tabs
        className="top-tabs"
        data-on={on ? '' : undefined}
        value={value}
        onValueChange={(v) => openFull(String(v))}
      >
        <TabList className="top-tabs-list" aria-label="切换部件" activateOnFocus ref={listRef}>
          <span className="top-slider" ref={sliderRef} aria-hidden="true" />
          {TABS.map((id) => {
            const def = getDef(id)!;
            return (
              <Tab key={id} value={id}>
                {id === 'now' ? (
                  <span className="top-badge" aria-hidden="true">
                    <Badge size={14} />
                  </span>
                ) : (
                  def.icon
                )}
                {def.name}
              </Tab>
            );
          })}
        </TabList>
      </Tabs>
    </div>
  );
}
