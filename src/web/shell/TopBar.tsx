import { useLayoutEffect, useRef } from 'react';
import { getDef, useDesk } from '../state/desk';
import { closeFull, openFull } from '../state/actions';
import { viewGroup } from '../model/settings-nav';
import { entryGroup } from '../widgets/settings/entry';
import { StatusButton } from './StatusButton';
import { TopTabs } from './TopTabs';

/* 顶栏一行：左边状态钮（StatusButton），中间全屏时的标签条（TopTabs），最右边「设置」钮。左右各离窗口边 24。
   固定在窗口最上面，盖在全屏的暗层上面（全屏时桌面糊暗了，顶栏照样清楚）；整条不接鼠标，只有里面的钮接，所以全屏时点顶栏的空处和点窗口外面一样退出全屏。
   「设置」钮和标签是同一种药丸（库的 .ll-tab：32 高、图标 14）：点了开「设置」的全屏，开着时是选中的样子，再点还原。
   左边的槽占满剩下的宽度；标签条出现时槽的最大宽度改成「页面正中到标签条左边」：条再宽也不把标签条推走，要碰上时条先截短（styles/top.css 的 --tabs-w 是量出来的标签条宽度） */
export function TopBar() {
  const inSettings = useDesk((s) => s.full?.id === 'settings');
  const tabsOn = useDesk((s) => !!s.full);
  const settings = getDef('settings');
  const ref = useRef<HTMLElement>(null);
  /* 量标签条有多宽（五个标签的字不变，一般只量一次；字体加载完、窗口缩放时再量） */
  useLayoutEffect(() => {
    const bar = ref.current!;
    const list = bar.querySelector<HTMLElement>('.top-tabs-list');
    if (!list) return;
    const fit = () => bar.style.setProperty('--tabs-w', list.offsetWidth + 'px');
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(list);
    return () => ro.disconnect();
  }, []);
  return (
    <header className="top" id="top" ref={ref} data-tabs={tabsOn ? 'on' : 'off'}>
      <div className="top-left">
        <StatusButton />
      </div>
      <TopTabs />
      <div className="top-right">
        <button
          type="button"
          className="ll-tab top-set"
          aria-current={inSettings ? 'true' : undefined}
          onClick={() => {
            if (inSettings) return void closeFull();
            viewGroup(entryGroup());
            openFull('settings');
          }}
        >
          {settings?.icon}
          设置
        </button>
      </div>
    </header>
  );
}
