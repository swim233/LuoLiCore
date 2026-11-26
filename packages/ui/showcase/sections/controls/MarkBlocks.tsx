import { Badge, Chevron, Dot, Spinner, Tag } from '../../../src/controls';
import type { DotTone } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { Group, Matrix, useStageKind } from './shared';

/* 「标签」「数字徽标」「状态点」「转圈」「小箭头」五块 */

export function TagBlock() {
  return (
    <Group id="ctl-tag">
      <Matrix
        name="tag"
        rows={[
          ['outline', 'outline'],
          ['soft', 'soft'],
        ]}
        cols={[
          ['d-sm', '默认 · sm'],
          ['a-sm', 'accent · sm'],
          ['s-sm', 'star · sm'],
          ['d-md', '默认 · md'],
          ['s-md', 'star · md'],
        ]}
        render={(v, c) => (
          <Tag
            variant={v as 'outline' | 'soft'}
            tone={c.startsWith('a') ? 'accent' : c.startsWith('s') ? 'star' : undefined}
            size={c.endsWith('md') ? 'md' : undefined}
          >
            标签
          </Tag>
        )}
      />
    </Group>
  );
}

export function BadgeBlock() {
  return (
    <Group id="ctl-badge">
      <Matrix
        name="badge"
        rows={[['badge', '徽标']]}
        cols={[
          ['star', 'star'],
          ['accent', 'accent'],
          ['neutral', 'neutral'],
          ['many', '三位数'],
          ['empty', '没有内容'],
        ]}
        render={(_, c) =>
          c === 'many' ? (
            <Badge>99+</Badge>
          ) : c === 'empty' ? (
            <Badge />
          ) : (
            <Badge tone={c === 'star' ? undefined : (c as 'accent' | 'neutral')}>3</Badge>
          )
        }
      />
    </Group>
  );
}

export function DotBlock() {
  return (
    <Group id="ctl-dot">
      <Matrix
        name="dot"
        rows={[['dot', '点']]}
        cols={[
          ['', '默认'],
          ['accent', 'accent'],
          ['quote', 'quote'],
          ['star', 'star'],
          ['tool', 'tool'],
          ['warning', 'warning'],
          ['danger', 'danger'],
          ['ok', 'ok'],
        ]}
        render={(_, c) => <Dot tone={(c || undefined) as DotTone | undefined} />}
      />
    </Group>
  );
}

export function SpinnerBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-spin">
      <Stage kind={kind}>
        <div className="sc-row" data-demo="spinner">
          <span>
            默认 <Spinner />
          </span>
          <span>
            accent <Spinner tone="accent" />
          </span>
          <span>
            tool <Spinner tone="tool" />
          </span>
          <span>
            dim <Spinner tone="dim" />
          </span>
        </div>
      </Stage>
    </Group>
  );
}

export function ChevronBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-chev">
      <Stage kind={kind}>
        <div className="sc-row" data-demo="chevrons">
          {(['right', 'down', 'left', 'up'] as const).map((d) => (
            <span key={d} className="sc-chev-demo">
              <Chevron dir={d} /> {d}
            </span>
          ))}
          <button
            className="sc-chev-btn"
            type="button"
            aria-expanded="false"
            onClick={(e) => {
              const b = e.currentTarget;
              b.setAttribute('aria-expanded', String(b.getAttribute('aria-expanded') !== 'true'));
            }}
          >
            点一下转向
            <Chevron />
          </button>
        </div>
      </Stage>
    </Group>
  );
}
