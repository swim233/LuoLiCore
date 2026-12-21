import { useState } from 'react';
import { Button, Empty, Field, Notice, Skeleton } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { Group, Matrix, useStageKind } from '../shared';

/* 「提示条」「空状态」「骨架条」三块 */

export function NoticeBlock() {
  const [n, setN] = useState(0);
  return (
    <Group id="ctl-notice">
      <Matrix
        name="notice"
        rows={[
          ['sm', 'sm'],
          ['lg', 'lg'],
        ]}
        cols={[
          ['text', '一句话'],
          ['danger', 'danger'],
          ['btn', '带按钮'],
          ['danger-btn', 'danger 带按钮'],
        ]}
        render={(size, col) => (
          <Notice
            size={size === 'lg' ? 'lg' : undefined}
            tone={col.startsWith('danger') ? 'danger' : undefined}
            role="status"
          >
            {col.startsWith('danger') ? '读取失败' : '加载中…'}
            {col.endsWith('btn') && <Button size={size === 'lg' ? 'md' : 'xs'}>重试</Button>}
          </Notice>
        )}
      />
      <h4 className="sc-h4">试用</h4>
      <Stage kind={useStageKind()}>
        <Notice size="lg" role="status" data-demo="notice">
          <span>
            已点击 <b data-demo-count="notice">{n}</b> 次
          </span>
          <Button onClick={() => setN(n + 1)}>点击</Button>
        </Notice>
      </Stage>
    </Group>
  );
}

export function EmptyBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-empty">
      <Stage kind={kind}>
        <div className="sc-pill-row">
          {(
            [
              [
                'title-text',
                '空的：现状 + 下一步',
                { title: '这个会话还没有任务。' },
                '对洛璃说「提醒我……」即可创建。',
              ],
              ['title', '仅一句话', { title: '加载中…' }, null],
              [
                'action',
                '读取失败：一句话 + 重试',
                {
                  title: '读取记忆失败，请重试。',
                  action: <Button size="sm">重试</Button>,
                },
                null,
              ],
              ['text', '没有标题', {}, '尚无会话'],
            ] as const
          ).map(([id, name, props, text]) => (
            <div key={id} className="sc-env-col" style={{ width: 220 }} data-demo={`empty-${id}`}>
              <span className="sc-stage-tag">{name}</span>
              <Empty {...props}>{text}</Empty>
            </div>
          ))}
          <div className="sc-env-stack" style={{ width: 220 }}>
            <span className="sc-stage-tag">flat</span>
            <Empty flat data-demo="empty-flat">
              今天尚无回复
            </Empty>
          </div>
        </div>
      </Stage>
    </Group>
  );
}

export function SkeletonBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-skeleton">
      <Stage kind={kind}>
        <div className="sc-env-stack" style={{ maxWidth: 360 }}>
          <Field label="线">
            <Skeleton data-demo="skel-line" />
          </Field>
          <Field label="block">
            <Skeleton shape="block" data-demo="skel-block" />
          </Field>
          <Field label="block，高 120">
            <Skeleton shape="block" style={{ height: 120 }} data-demo="skel-tall" />
          </Field>
        </div>
      </Stage>
    </Group>
  );
}
