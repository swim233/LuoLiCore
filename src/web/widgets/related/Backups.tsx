import { useRef } from 'react';
import { Button } from '@luoli/ui/controls';
import type { MemoryBackup } from '../../../server/types';
import type { MemoryList } from '../../model/memory';
import { opKey, useMemory } from '../../model/memory';
import { backupNote, backupTitle, currentOf, labelOf } from '../../model/memory-rules';
import { useAssistantName } from '../../model/who';
import { FoldRows } from './FoldRows';
import { focusBack } from './mem-dom';
import { restoreBackup } from './memory-actions';
import { Id, Parts, RowErr } from './MemoryRow';

const buttonOf = (id: number) => `[data-backup="${id}"] .ll-btn`;

function BackupRow({
  convId,
  b,
  now,
  heir,
  down,
}: {
  convId: string;
  b: MemoryBackup;
  /** 更新的那种下面一行：现在的内容 */
  now: string | null;
  /** 恢复以后这一行没了，焦点给哪一条的「恢复」 */
  heir: number | undefined;
  down: boolean;
}) {
  const busy = useMemory((s) => !!s.busy[opKey(convId, 'restore', b.id)]);
  const failure = useMemory((s) => s.errors[opKey(convId, 'restore', b.id)]);
  const next = useRef(heir);
  next.current = heir;
  const restore = async (button: HTMLElement) => {
    const back = focusBack(button);
    const done = await restoreBackup(convId, b.id);
    if (done && (document.activeElement === button || document.activeElement === document.body))
      back(next.current === undefined ? undefined : buttonOf(next.current));
  };
  return (
    <div
      role="listitem"
      className="rl-row rl-bk"
      data-backup={b.id}
      data-off={down || busy ? '' : undefined}
      aria-busy={busy || undefined}
    >
      <Button
        size="sm"
        aria-disabled={down || busy || undefined}
        aria-label={`恢复 ${labelOf(b.memory)}`}
        onClick={(e) => {
          if (!down && !busy) void restore(e.currentTarget);
        }}
      >
        恢复
      </Button>
      <p className="rl-text">{b.memory.content}</p>
      <div className="rl-meta">
        <Parts>{[<Id key="id" m={b.memory} />, ...backupTitle(b).split(' · ')]}</Parts>
      </div>
      {now && <small className="rl-now">{now}</small>}
      {failure && <RowErr text={failure} />}
    </div>
  );
}

/** 「最近的改动」：删掉的、更新前的，能恢复 */
export function Backups({
  convId,
  list,
  down,
}: {
  convId: string;
  list: MemoryList;
  down: boolean;
}) {
  const assistant = useAssistantName();
  const { backups, memories, digest } = list;
  return (
    <>
      <FoldRows
        label="最近的改动"
        items={backups.map((b, i) => ({
          key: String(b.id),
          node: (
            <BackupRow
              convId={convId}
              b={b}
              now={currentOf(b, memories, digest)}
              heir={(backups[i + 1] ?? backups[i - 1])?.id}
              down={down}
            />
          ),
        }))}
      />
      <p className="rl-foot">{backupNote(list.limits.backupDays, assistant)}</p>
    </>
  );
}
