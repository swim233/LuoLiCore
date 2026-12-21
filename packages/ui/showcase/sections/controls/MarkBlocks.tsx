import { Avatar, Badge, Chevron, Code, Dot, Spinner, Tag } from '../../../src/controls';
import type { DotTone, TagProps } from '../../../src/controls';
import { DEMO_SRC } from '../../pages/avatar';
import { PART_HUE } from '../../pages/tag';
import { Stage } from '../../components/Stage';
import { Group, Matrix, useStageKind } from '../shared';

/* 「标签」「数字徽标」「状态点」「转圈」「小箭头」五块 */

export function TagBlock() {
  return (
    <Group id="ctl-tag">
      <Matrix
        name="tag"
        rows={[
          ['sm', 'sm · 高 18'],
          ['md', 'md · 高 22'],
        ]}
        cols={[
          ['default', '默认'],
          ['accent', 'accent'],
          ['state', 'state'],
          ['star', 'star'],
          ['ok', 'ok'],
          ['danger', 'danger'],
          ['part', '部件色'],
        ]}
        render={(r, c) => (
          <Tag
            tone={c === 'default' || c === 'part' ? undefined : (c as TagProps['tone'])}
            hue={c === 'part' ? PART_HUE : undefined}
            size={r === 'md' ? 'md' : undefined}
          >
            标签
          </Tag>
        )}
      />
      <Matrix
        name="code"
        rows={[['code', '代码标签']]}
        cols={[
          ['fetch', '工具名'],
          ['arg', '参数名'],
          ['long', '长一点'],
        ]}
        render={(_, c) => (
          <Code>{c === 'fetch' ? 'fetch' : c === 'arg' ? 'max_chars' : 'memory_delete'}</Code>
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
          ['state', 'state'],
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
            <Badge tone={c === 'star' ? undefined : (c as 'accent' | 'state' | 'neutral')}>3</Badge>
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
          ['state', 'state'],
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
            state <Spinner tone="state" />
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
            点击转向
            <Chevron />
          </button>
        </div>
      </Stage>
    </Group>
  );
}

export function AvatarBlock() {
  return (
    <Group id="ctl-avatar">
      <Matrix
        name="avatar"
        rows={[
          ['80', '80'],
          ['34', '34'],
          ['28', '28'],
          ['22', '22'],
        ]}
        cols={[
          ['0', '蓝'],
          ['1', '绿'],
          ['mono', '字母'],
          ['mark', '命令行'],
          ['img', '有图'],
          ['broken', '图坏了'],
        ]}
        render={(r, c) => (
          <Avatar
            size={Number(r) as 22 | 28 | 34 | 80}
            color={`var(--ll-who-${c === '1' ? 1 : c === 'mono' ? 2 : 0})`}
            name={c === '1' ? '读书会' : c === 'mono' ? 'Nori' : '星空观测站'}
            mark={c === 'mark' ? '>_' : undefined}
            src={c === 'img' ? DEMO_SRC : c === 'broken' ? '/没有这张图.png' : undefined}
          />
        )}
      />
    </Group>
  );
}
