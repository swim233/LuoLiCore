import { useState } from 'react';
import type { ComponentProps } from 'react';
import { Button, ConfirmButton, Seg, Switch } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { Group, Matrix, useStageKind } from '../shared';

/* 「开关」「分段选择」「两步确认的按钮」三块 */

/** 能拨的开关（库的）：点一下拨一下 */
function LiveSwitch({
  initial,
  ...rest
}: { initial: boolean } & Omit<ComponentProps<typeof Switch>, 'checked' | 'onChange'>) {
  const [on, setOn] = useState(initial);
  return <Switch checked={on} onChange={setOn} {...rest} />;
}

export function SwitchBlock() {
  return (
    <Group id="ctl-switch">
      <Matrix
        name="switch"
        rows={[
          ['bare', '轨道'],
          ['label', '轨道加文字'],
          ['boxed-md', '带底 · md'],
          ['boxed-lg', '带底 · lg'],
        ]}
        cols={[
          ['off', '关'],
          ['on', '开'],
          ['hover', '悬停'],
          ['focus', '键盘焦点'],
          ['disabled', '禁用'],
        ]}
        render={(row, col) => (
          <LiveSwitch
            key={col}
            initial={col === 'on' || col === 'focus'}
            boxed={row.startsWith('boxed')}
            size={row === 'boxed-lg' ? 'lg' : undefined}
            label={row === 'bare' ? undefined : '动画'}
            aria-label={row === 'bare' ? '动画' : undefined}
            disabled={col === 'disabled'}
            className={col === 'hover' ? 'sc-hover' : col === 'focus' ? 'sc-focus' : undefined}
          />
        )}
      />
    </Group>
  );
}

export function SegBlock() {
  const kind = useStageKind();
  const [v, setV] = useState('system');
  return (
    <Group id="ctl-seg">
      <Stage kind={kind}>
        <div className="sc-ctl-stack" data-demo="seg">
          <Seg
            label="动画"
            value={v}
            onPick={setV}
            items={[
              ['system', '跟随系统', '跟随系统的「减少动态效果」'],
              ['on', '开', '固定为开'],
              ['off', '关', '固定为关'],
            ]}
          />
          <Seg
            label="禁用"
            value="on"
            onPick={() => {}}
            items={[
              ['system', '跟随系统'],
              ['on', '开'],
              ['off', '关'],
            ]}
            data-disabled-demo=""
          />
          <div className="sc-note" style={{ margin: 0 }}>
            当前项：<b data-live-value="">{v}</b>
          </div>
        </div>
      </Stage>
    </Group>
  );
}

export function ConfirmBlock() {
  const kind = useStageKind();
  const [n, setN] = useState(0);
  return (
    <Group id="ctl-confirm">
      <h4 className="sc-h4">试用</h4>
      <Stage kind={kind}>
        <div className="sc-row" data-live="confirm">
          <ConfirmButton onConfirm={() => setN(n + 1)} armedLabel="再点一次恢复" data-live-btn="">
            恢复默认布局
          </ConfirmButton>
          <ConfirmButton
            onConfirm={() => setN(n + 1)}
            armedLabel="确认删除？"
            variant="ghost"
            size="sm"
            timeout={5000}
            data-live-btn2=""
          >
            删除（5 秒）
          </ConfirmButton>
          <Button size="sm">替换</Button>
          <ConfirmButton onConfirm={() => setN(n + 1)} armedPrefix="再点一次" size="sm">
            清除
          </ConfirmButton>
          <span className="sc-note" style={{ margin: 0 }}>
            已确认 <b data-confirm-count="">{n}</b> 次
          </span>
        </div>
      </Stage>
    </Group>
  );
}
