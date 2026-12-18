import { Switch } from '@luoli/ui/controls';
import { useMotionOn } from '@luoli/ui/motion';
import { chooseMotion, usePrefs } from '../../lib/prefs';
import { setFps } from '../../state/appearance';
import { RowShell } from './rows';

/* 「外观」的各项：存在浏览器里（lib/prefs.ts），不经核心服务，改了立刻生效（动画、帧率显示）。
   状态在 lib/prefs.ts（动画开关在 @luoli/ui/motion，由 prefs.ts 存），开发模式的演示面板也是它，所以两处同步。
   和别的设置一样用库的设置行；开和关一律是滑动开关。字照 .grill/settings/copy-final.json */

export function Appearance() {
  const p = usePrefs((x) => x);
  const motion = useMotionOn();
  return (
    <div className="set-rows">
      <RowShell label="动画" desc="装饰性的动画">
        <Switch aria-label="动画" checked={motion} onChange={chooseMotion} />
      </RowShell>
      <RowShell label="帧率显示">
        <Switch aria-label="帧率显示" checked={p.fps} onChange={setFps} />
      </RowShell>
    </div>
  );
}
