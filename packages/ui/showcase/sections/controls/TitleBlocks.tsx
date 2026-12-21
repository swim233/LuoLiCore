import { useState } from 'react';
import { Time, Title } from '../../../src/controls';
import type { TitleLevel } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { DEMO_NOW } from '../../pages/time';
import { CARD_HUE } from '../../pages/title';
import { Group, Matrix, useStageKind } from '../shared';

/* 「标题」「时间」两块 */

const LEVELS: readonly (readonly [TitleLevel, string, string])[] = [
  ['page', '页面 17/600', '设置'],
  ['col', '栏 15/600', '全部会话'],
  ['sec', '小节 12/600', '定时任务'],
  ['nav', '导航 11/500', '核心服务'],
  ['card', '卡片 13/600', '今日概况'],
];

export function TitleBlock() {
  const kind = useStageKind();
  const [open, setOpen] = useState(true);
  return (
    <Group id="ctl-title">
      <Matrix
        name="title"
        rows={LEVELS.map(([id, label]) => [id, label] as const)}
        cols={[['title', '标题']]}
        render={(r) => (
          <Title level={r as TitleLevel} hue={r === 'card' ? CARD_HUE : undefined}>
            {LEVELS.find(([id]) => id === r)?.[2]}
          </Title>
        )}
      />
      <h4 className="sc-h4">小节：计数和折叠</h4>
      <Stage kind={kind}>
        <div className="sc-env-stack" style={{ width: 280, paddingLeft: 24 }} data-demo="title-sec">
          <Title level="sec" count="14 个">
            全部会话
          </Title>
          <Title level="sec" count="3 个" expanded={open} onToggle={() => setOpen(!open)}>
            定时任务
          </Title>
        </div>
      </Stage>
    </Group>
  );
}

export function TimeBlock() {
  const when = (c: string) =>
    c === 'today'
      ? new Date(2026, 11, 9, 9, 5)
      : c === 'yesterday'
        ? new Date(2026, 11, 8, 16, 48)
        : c === 'earlier'
          ? new Date(2026, 11, 6, 16, 48)
          : new Date(2025, 11, 31, 23, 59);
  return (
    <Group id="ctl-time">
      <Matrix
        name="time"
        rows={[
          ['short', '短（列表行右上角）'],
          ['clock', '带钟点（时间线）'],
        ]}
        cols={[
          ['today', '今天'],
          ['yesterday', '昨天'],
          ['earlier', '更早'],
          ['year', '跨年'],
        ]}
        render={(r, c) => <Time now={DEMO_NOW} value={when(c)} clock={r === 'clock'} />}
      />
    </Group>
  );
}
