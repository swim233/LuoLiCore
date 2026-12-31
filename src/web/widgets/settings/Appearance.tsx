import { Switch } from '@luoli/ui/controls';
import { useMotionOn } from '@luoli/ui/motion';
import { chooseMotion, usePrefs } from '../../lib/prefs';
import { setFps } from '../../state/appearance';
import { Row, SecBlock } from './parts';

/* 「外观」的各项：存在浏览器里（lib/prefs.ts），不经核心服务，改了立刻生效 */

export function Appearance({ note }: { note?: string }) {
  const p = usePrefs((x) => x);
  const motion = useMotionOn();
  return (
    <SecBlock note={note}>
      <Row name="动画" desc="装饰性的动画">
        <Switch aria-label="动画" checked={motion} onChange={chooseMotion} />
      </Row>
      <Row name="帧率显示">
        <Switch aria-label="帧率显示" checked={p.fps} onChange={setFps} />
      </Row>
    </SecBlock>
  );
}
