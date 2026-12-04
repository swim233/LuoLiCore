import { useState } from 'react';
import { Pane } from '../../../src/scroll';
import { Switch } from '../../../src/controls';
import { LitWin } from '../../components/LitWin';
import { Stage } from '../../components/Stage';
import { CATEGORY_HUE } from '../../lib/stage-lit';
import { Group } from '../controls/shared';

/* 「窗格」一块：放在光面的窗口里，标题、选会话那一行、输入框浮在内容上面，内容滚进去的部分由浅到深地糊。
   开关模拟形变、整理拖动期间：库不认识外壳，由用的地方对模糊层写 backdrop-filter: none（见 pane.css 开头的注释）。
   两扇窗口：内容多的两边有渐变带，内容不够一屏的两边都没有。 */
const LINES = Array.from({ length: 28 }, (_, i) => `窗口里的内容：第 ${i + 1} 行`);

const SHORT = ['窗口里的内容：第 1 行', '窗口里的内容：第 2 行'];

function Win({ lines, noBlur, name }: { lines: string[]; noBlur: boolean; name: string }) {
  return (
    <LitWin
      hue={CATEGORY_HUE.scroll}
      scale={1.1}
      className={`sc-scr-win${noBlur ? ' sc-scr-noblur' : ''}`}
      data-demo={name}
      data-noblur={noBlur ? '' : undefined}
    >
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
  const [noBlur, setNoBlur] = useState(false);
  return (
    <Group id="scr-pane">
      <div className="sc-pill-row sc-scr-ctl">
        <Switch
          checked={noBlur}
          onChange={setNoBlur}
          label="形变、整理期间：仅留渐变"
          data-demo="pane-noblur"
        />
      </div>
      <Stage kind="page">
        <div className="sc-pill-row" style={{ alignItems: 'flex-start' }}>
          <Win lines={LINES} noBlur={noBlur} name="pane" />
          <Win lines={SHORT} noBlur={noBlur} name="pane-short" />
        </div>
      </Stage>
    </Group>
  );
}
