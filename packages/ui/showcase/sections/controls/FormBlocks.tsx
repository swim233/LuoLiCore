import { useState } from 'react';
import { ConfirmButton, Field, Link, Seg } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { Group, useStageKind } from '../shared';

/* 「表单项」「链接」两块 */

const MOTION_ITEMS = [
  ['system', '跟随系统'],
  ['on', '开'],
  ['off', '关'],
] as const;
const MOTION_HINT = '跟随系统，或固定为开、关';

export function FieldBlock() {
  const kind = useStageKind();
  const [v, setV] = useState('system');
  return (
    <Group id="ctl-field">
      <Stage kind={kind}>
        <div className="sc-pill-row sc-m-fields" style={{ alignItems: 'flex-start' }}>
          <div className="sc-env-fields" style={{ width: 300 }} data-demo="field-col">
            <Field label="动画" hint={MOTION_HINT}>
              <Seg label="动画" value={v} items={MOTION_ITEMS} onPick={setV} />
            </Field>
            <Field label="布局" hint="恢复成默认的部件和大小">
              <ConfirmButton onConfirm={() => {}} armedLabel="再点一次恢复">
                恢复默认布局
              </ConfirmButton>
            </Field>
          </div>
          <div style={{ width: 340 }} data-demo="field-row">
            <div className="ll-inset sc-m-skel-live">
              <b>外观</b>
              <Field layout="row" label="动画" hint={MOTION_HINT}>
                <Seg label="动画" value={v} items={MOTION_ITEMS} onPick={setV} />
              </Field>
            </div>
          </div>
        </div>
      </Stage>
    </Group>
  );
}

export function LinkBlock() {
  const kind = useStageKind();
  const [clicks, setClicks] = useState(0);
  return (
    <Group id="ctl-link">
      <Stage kind={kind}>
        <div className="sc-env-text" onClick={() => setClicks((c) => c + 1)} data-demo="link-text">
          群里有人发了{' '}
          <Link href="https://example.com/notes" data-demo="link">
            一篇笔记
          </Link>
          ，原地址是{' '}
          <Link
            href="https://example.com/very/long/path/that/keeps/going"
            variant="auto"
            data-demo="link-auto"
          >
            https://example.com/very/long/path/that/keeps/going
          </Link>
          。外层点击 <b data-demo-count="link-outer">{clicks}</b> 次
        </div>
        <div className="sc-env-text" style={{ marginTop: 10 }} data-demo="link-spans">
          span 写法：
          <span className="ll-link" data-demo="link-span">
            未设置地址的链接
          </span>
          、
          <span className="ll-link" data-variant="auto" data-demo="link-span-auto">
            https://example.com/not-yet
          </span>
        </div>
      </Stage>
    </Group>
  );
}
