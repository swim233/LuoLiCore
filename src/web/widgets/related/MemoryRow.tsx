import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { IconButton } from '@luoli/ui/controls';
import { IconEdit, IconTrash } from '@luoli/ui/icons';
import type { Memory } from '../../../server/types';
import { KindTag } from '../../components/ConvName';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { opKey, startEdit, useMemory } from '../../model/memory';
import { byline, labelOf, refText } from '../../model/memory-rules';
import { useAssistantName } from '../../model/who';
import type { Ghost } from './ghost-rules';
import { reveal } from './mem-dom';

/** 小字一行：几段之间一个点，一段放不下时整段折到下一行。点由 related.css 画在每一段前面，排在行首的裁掉 */
export function Parts({ children }: { children: ReactNode[] }) {
  return (
    <small>
      <span className="rl-parts">
        {children.map((part, i) => (
          <span key={i} className="rl-part">
            {part}
          </span>
        ))}
      </span>
    </small>
  );
}

/** 开头的编号；往事没有编号，写「往事」 */
export const Id = ({ m }: { m: Pick<Memory, 'ref' | 'digest'> }) =>
  m.digest ? <b>{labelOf(m)}</b> : labelOf(m);

/** 没做成的原因，写在那一行下面，要看得见 */
export function RowErr({ text }: { text: string }) {
  const el = useRef<HTMLParagraphElement>(null);
  useEffect(() => reveal(el.current), [text]);
  return (
    <p className="rl-err" role="alert" ref={el}>
      {text}
    </p>
  );
}

/** 合并后的那份里，这一条是在哪个会话里新增的 */
function Origin({ origin, convId }: { origin: string; convId: string }) {
  const conv = db.conv(origin);
  if (origin === convId || !conv) return <>此会话</>;
  const name = convNameOf(conv.title, conv.kind);
  return (
    <span title={name}>
      <KindTag kind={conv.kind} title={conv.title} /> {name}
    </span>
  );
}

/** 一条记忆，「修改」「删除」平时就在，很淡 */
export function MemoryRow({
  convId,
  m,
  down,
  onDelete,
}: {
  convId: string;
  m: Memory;
  down: boolean;
  onDelete: (m: Memory, button: HTMLElement) => void;
}) {
  const assistant = useAssistantName();
  const shared = useMemory((s) => !!s.shared[convId]);
  const busy = useMemory(
    (s) => !!s.busy[opKey(convId, 'delete', m.ref)] || !!s.busy[opKey(convId, 'update', m.ref)],
  );
  const failure = useMemory((s) => s.errors[opKey(convId, 'delete', m.ref)]);
  const off = down || busy;
  const from = shared && !m.digest && m.origin && (m.origin === convId || db.conv(m.origin));
  return (
    <div
      role="listitem"
      className="rl-row"
      data-ref={m.ref}
      data-off={off ? '' : undefined}
      aria-busy={busy || undefined}
    >
      <p className="rl-text">{m.content}</p>
      <div className="rl-meta">
        <Parts>
          {[
            <Id key="id" m={m} />,
            ...byline(m, assistant).split(' · '),
            ...(from ? [<Origin key="from" origin={m.origin!} convId={convId} />] : []),
          ]}
        </Parts>
        <span className="rl-acts">
          <IconButton
            size="sm"
            data-act="edit"
            aria-label={`修改 ${labelOf(m)}`}
            title="修改"
            aria-disabled={off || undefined}
            onClick={() => {
              if (!off) startEdit(convId, m.ref, m.content);
            }}
          >
            <IconEdit />
          </IconButton>
          <IconButton
            size="sm"
            edge="end"
            data-act="delete"
            aria-label={`删除 ${labelOf(m)}`}
            title="删除"
            aria-disabled={off || undefined}
            onClick={(e) => {
              if (!off) onDelete(m, e.currentTarget);
            }}
          >
            <IconTrash />
          </IconButton>
        </span>
      </div>
      {failure && <RowErr text={failure} />}
    </div>
  );
}

/** 删掉以后留一会儿的占位，和原来那一行同高：连着删几条时手不用跟着往上挪 */
export function GhostRow({ ghost, onLeave }: { ghost: Ghost; onLeave: () => void }) {
  return (
    <div
      className="rl-ghost"
      role="listitem"
      style={{ height: ghost.height }}
      onPointerLeave={onLeave}
    >
      {ghost.digest ? '已删除往事' : `已删除 ${refText(ghost.ref)}`}
    </div>
  );
}
