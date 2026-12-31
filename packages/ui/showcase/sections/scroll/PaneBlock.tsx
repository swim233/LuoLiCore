import { Pane } from '../../../src/scroll';
import { LitWin } from '../../components/LitWin';
import { Stage } from '../../components/Stage';
import { Group } from '../shared';

/* 「窗格」一块：放在一扇窗口里，标题、选会话那一行、输入框浮在内容上面，内容滚进去的部分淡进底色里。
   两扇窗口：内容多的两边有渐变带，内容不够一屏的两边都没有。 */
const LINES = Array.from({ length: 28 }, (_, i) => `窗口里的内容：第 ${i + 1} 行`);

const SHORT = ['窗口里的内容：第 1 行', '窗口里的内容：第 2 行'];

function Win({ lines, name }: { lines: string[]; name: string }) {
  return (
    <LitWin className="sc-scr-win" data-demo={name}>
      <div className="sc-scr-title">窗口标题</div>
      <Pane
        top={<div className="sc-scr-bar">星空观测站</div>}
        bottom={<div className="sc-scr-composer">输入框</div>}
      >
        <div className="ll-pane-sc sc-scr-body" data-demo={`${name}-scroll`}>
          {lines.map((t) => (
            <p key={t}>{t}</p>
          ))}
        </div>
      </Pane>
    </LitWin>
  );
}

export function PaneBlock() {
  return (
    <Group id="scr-pane">
      <Stage kind="page">
        <div className="sc-pill-row" style={{ alignItems: 'flex-start' }}>
          <Win lines={LINES} name="pane" />
          <Win lines={SHORT} name="pane-short" />
        </div>
      </Stage>
    </Group>
  );
}
