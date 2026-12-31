import type { ReactNode } from 'react';
import { Button } from '../../src/controls';
import { Input } from '../../src/forms';
import { Stage } from '../components/Stage';
import { Group } from './shared';

/* 「面」页：四种面都是类名（src/surfaces/face.css），摆在页面底上 */

function Face({
  id,
  title,
  cls,
  children,
}: {
  id: string;
  title: string;
  cls: string;
  children: ReactNode;
}) {
  return (
    <Group id={id} title={title} sub={`.${cls}`}>
      <Stage kind="page">{children}</Stage>
    </Group>
  );
}

const SAMPLE = '一块面：底、圆角、细边都由类名给。';

export function Surfaces() {
  return (
    <>
      <Face id="surf-face" title="卡片" cls="ll-face">
        <div
          className="ll-face"
          data-demo="face"
          style={{
            width: 260,
            padding: '16px 20px',
            borderRadius: 'var(--ll-radius-22)',
            background: 'var(--ll-l1)',
          }}
        >
          {SAMPLE}
        </div>
      </Face>
      <Face id="surf-ctl" title="控件" cls="ll-ctl">
        <div style={{ width: 260 }} data-demo="ctl">
          <Input aria-label="输入框" placeholder="聚焦时边亮起来" />
        </div>
      </Face>
      <Face id="surf-box" title="分组的盒子" cls="ll-box">
        <div className="ll-box" style={{ width: 260 }} data-demo="box">
          {SAMPLE}
          <p>
            <Button size="sm">按钮</Button>
          </p>
        </div>
      </Face>
      <Face id="surf-pop" title="浮层" cls="ll-pop">
        <div className="ll-pop" style={{ width: 260, padding: '12px 16px' }} data-demo="pop">
          {SAMPLE}
        </div>
      </Face>
    </>
  );
}
