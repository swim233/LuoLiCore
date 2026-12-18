import { useState } from 'react';
import { Avatar } from '../../../src/controls';
import { ProfileCard } from '../../../src/overlay';
import type { ProfileStatus } from '../../../src/overlay';
import { Stage } from '../../components/Stage';
import { profileOf } from '../../pages/profile-card';
import { Group } from '../controls/shared';

/* 「资料卡」一块：人（有用户名、没有用户名）、群、统计加载中、读取失败、找不到；每一格是一张一直开着的卡片，画在格子里（container），不要焦点（autoFocus 关）。
   「读取失败」的重试能点：回到加载，过一会儿变成已取到。 */
const CELLS: readonly {
  key: string;
  caption: string;
  kind: 'person' | 'group';
  username: boolean;
  status: ProfileStatus;
}[] = [
  { key: 'person', caption: '人（有用户名）', kind: 'person', username: true, status: 'ready' },
  {
    key: 'person-plain',
    caption: '人（没有用户名）',
    kind: 'person',
    username: false,
    status: 'ready',
  },
  { key: 'group', caption: '群', kind: 'group', username: false, status: 'ready' },
  { key: 'loading', caption: '统计加载中', kind: 'person', username: true, status: 'loading' },
  { key: 'error', caption: '读取失败', kind: 'person', username: true, status: 'error' },
  { key: 'missing', caption: '找不到', kind: 'person', username: true, status: 'missing' },
];

function Cell({ c }: { c: (typeof CELLS)[number] }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<ProfileStatus>(c.status);
  const p = profileOf({ kind: c.kind, username: c.username });
  const missing = status === 'missing';
  return (
    <div className="sc-pc-cell" data-pc-cell={c.key}>
      <span className="sc-ov-cap">{c.caption}</span>
      <div className="sc-pc-box" ref={setBox}>
        <div className="sc-pc-anchor">
          <ProfileCard
            open
            onOpenChange={() => {}}
            trigger={
              <button type="button" className="sp-pc-trigger">
                <Avatar size={34} name={p.name} color="var(--ll-who-1)" aria-hidden="true" />
                <span>{missing ? '@ghost_user' : p.name}</span>
              </button>
            }
            avatar={<Avatar size={80} name={p.name} color="var(--ll-who-1)" />}
            name={missing ? '@ghost_user' : p.name}
            tag={p.tag}
            rows={p.rows}
            stats={p.stats}
            status={status}
            onRetry={() => {
              setStatus('loading');
              setTimeout(() => setStatus('ready'), 1200);
            }}
            container={box}
            autoFocus={false}
          />
        </div>
      </div>
    </div>
  );
}

export function ProfileCardBlock() {
  return (
    <Group id="ov-profile-card">
      <Stage kind="page">
        <div className="sc-pc-grid" data-demo="pc-states">
          {CELLS.map((c) => (
            <Cell key={c.key} c={c} />
          ))}
        </div>
      </Stage>
    </Group>
  );
}
