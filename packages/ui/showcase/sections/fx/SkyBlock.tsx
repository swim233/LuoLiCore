import { useState } from 'react';
import { Switch } from '../../../src/controls';
import { sky } from '../../../src/fx';
import { Group } from '../controls/shared';

/* 「背景星空」一块：就是整页垫在最底下的那张画布（展示页的 .sc-sky），在这一块里演示它的两个开关 */
export function SkyBlock() {
  const [held, setHeld] = useState(false);
  return (
    <Group id="fx-sky">
      <div className="sc-pill-row sc-fx-ctl">
        <Switch
          checked={held}
          onChange={(on) => {
            setHeld(on);
            sky.hold(on);
          }}
          label="停住背景星空"
          data-demo="sky-hold"
        />
      </div>
    </Group>
  );
}
