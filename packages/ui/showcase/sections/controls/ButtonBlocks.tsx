import { useState } from 'react';
import { Button, Chevron, IconButton } from '../../../src/controls';
import {
  IconArrange,
  IconCheck,
  IconEdit,
  IconMax,
  IconMin,
  IconRestore,
  IconX,
} from '../../../src/icons';
import { Stage } from '../../components/Stage';
import { Group, Matrix, StateTable, useStageKind } from './shared';

/* 「按钮」和「图标按钮」两块：所有样子 × 尺寸、各种状态、能点的小演示。
   块里只有演示和短的小标题：说明在页面的属性表、用法里，实现的尺寸颜色在 button.css、icon-button.css 的开头。 */

const VARIANTS = [
  ['soft', 'soft'],
  ['primary', 'primary'],
  ['danger', 'danger'],
  ['glass', 'glass'],
  ['ghost', 'ghost'],
] as const;
type Variant = (typeof VARIANTS)[number][0];
const SIZES = [
  ['xs', 'xs'],
  ['sm', 'sm'],
  ['md', 'md'],
  ['lg', 'lg'],
] as const;
type Size = (typeof SIZES)[number][0];

/* 能点的小演示：按下保持、点击计数 */
function Playground() {
  const [on, setOn] = useState(false);
  const [n, setN] = useState(0);
  return (
    <div className="sc-row" data-live="button">
      <Button pressed={on} onClick={() => setOn(!on)} data-live-toggle="">
        {on ? '按下保持：开' : '按下保持：关'}
      </Button>
      <Button variant="primary" onClick={() => setN(n + 1)} data-live-count="">
        点击（{n}）
      </Button>
      <Button variant="ghost" onClick={() => setN(0)}>
        <IconX />
        清零
      </Button>
      <IconButton aria-label="确认" onClick={() => setN(n + 10)}>
        <IconCheck />
      </IconButton>
    </div>
  );
}

export function ButtonBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-button">
      <Matrix
        name="button"
        rows={VARIANTS}
        cols={SIZES}
        render={(v, s) => (
          <Button variant={v as Variant} size={s as Size}>
            按钮
          </Button>
        )}
      />
      <h4 className="sc-h4">带图标</h4>
      <Stage kind={kind}>
        <div className="sc-row" data-demo="button-icons">
          <Button size="lg">
            <IconArrange />
            整理
          </Button>
          <Button>
            <IconCheck />
            完成
          </Button>
          <Button size="xs">
            摘要
            <Chevron />
          </Button>
          <Button variant="glass">
            回到最新
            <Chevron dir="down" />
          </Button>
        </div>
      </Stage>
      <h4 className="sc-h4">状态</h4>
      <StateTable
        name="button-states"
        rows={VARIANTS}
        render={(v, s) => (
          <Button
            variant={v as Variant}
            pressed={s.pressed}
            disabled={s.disabled}
            className={s.className}
          >
            按钮
          </Button>
        )}
      />
      <h4 className="sc-h4">试用</h4>
      <Stage kind={kind}>
        <Playground />
      </Stage>
    </Group>
  );
}

export function IconButtonBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-icon-button">
      <h4 className="sc-h4">状态</h4>
      <StateTable
        name="icon-button-states"
        rows={[['icon', '图标按钮']]}
        render={(_, s) => (
          <IconButton
            aria-label="还原"
            pressed={s.pressed}
            disabled={s.disabled}
            className={s.className}
          >
            <IconRestore />
          </IconButton>
        )}
      />
      <h4 className="sc-h4">三种大小</h4>
      <Stage kind={kind}>
        <div className="sc-row" data-demo="icon-button-sizes">
          <IconButton aria-label="修改" size="sm">
            <IconEdit />
          </IconButton>
          <IconButton aria-label="修改">
            <IconEdit />
          </IconButton>
          <IconButton aria-label="修改" size="lg">
            <IconEdit />
          </IconButton>
        </div>
      </Stage>
      <h4 className="sc-h4">几个图标按钮</h4>
      <Stage kind={kind}>
        <div className="sc-row" data-demo="icon-buttons">
          <IconButton aria-label="缩小">
            <IconMin />
          </IconButton>
          <IconButton aria-label="放大">
            <IconMax />
          </IconButton>
          <IconButton aria-label="整理">
            <IconArrange />
          </IconButton>
          <IconButton aria-label="关闭">
            <IconX />
          </IconButton>
        </div>
      </Stage>
    </Group>
  );
}
