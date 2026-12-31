import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Memory } from '../../../server/types';
import type { MemoryList as List } from '../../model/memory';
import { useMemory } from '../../model/memory';
import { FoldRows } from './FoldRows';
import { LateEmpty } from './LateEmpty';
import { FromGroups } from './FromGroups';
import { addGhost, dropGhost, GHOST_MS, placeGhosts, pruneGhosts } from './ghost-rules';
import type { Ghost } from './ghost-rules';
import { actOf, focusIfLost } from './mem-dom';
import { removeMemory } from './memory-actions';
import { MemoryEdit } from './MemoryEdit';
import { GhostRow, MemoryRow } from './MemoryRow';

/** 删掉的占位：删的时候先记下（接口没回来，行还在，不画），回来了才画；留 GHOST_MS 毫秒，鼠标移开也收 */
function useGhosts(refs: readonly string[]) {
  const [ghosts, setGhosts] = useState<Ghost[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((id) => clearTimeout(id));
  }, []);
  // 删掉又撤销、这一条回来了：占位没用了
  const key = refs.join(',');
  useEffect(() => {
    setGhosts((g) => {
      const next = pruneGhosts(g, key ? key.split(',') : []);
      return next.length === g.length ? g : next;
    });
  }, [key]);
  const drop = (ref: string) => {
    clearTimeout(timers.current.get(ref));
    timers.current.delete(ref);
    setGhosts((g) => dropGhost(g, ref));
  };
  return {
    ghosts,
    hold: (ghost: Ghost) => setGhosts((g) => addGhost(g, ghost)),
    done: (ref: string) => {
      setGhosts((g) => g.map((x) => (x.ref === ref ? { ...x, done: true } : x)));
      timers.current.set(
        ref,
        setTimeout(() => drop(ref), GHOST_MS),
      );
    },
    drop,
  };
}

/** 「记忆」：往事在最上面，别的按先后，合并后的那份下面还有来自群聊的 */
export function MemoryList({
  convId,
  list,
  down,
  scroller,
  late,
}: {
  convId: string;
  list: List;
  down: boolean;
  scroller: RefObject<HTMLDivElement | null>;
  /** 这一页先有过别的内容 */
  late: boolean;
}) {
  const editing = useMemory((s) => s.editing[convId]);
  const all = list.digest ? [list.digest, ...list.memories] : list.memories;
  const ghosts = useGhosts(all.map((m) => m.ref));
  const slots = placeGhosts(all, ghosts.ghosts);
  const onDelete = (m: Memory, button: HTMLElement) => {
    const at = slots.findIndex((s) => s.kind === 'item' && s.item.ref === m.ref);
    const prev = slots[at - 1];
    ghosts.hold({
      ref: m.ref,
      ...(m.digest ? { digest: true as const } : {}),
      after: prev ? (prev.kind === 'item' ? prev.item.ref : prev.ghost.ref) : null,
      height: button.closest('.rl-row')!.getBoundingClientRect().height,
      done: false,
    });
    const own = () => scroller.current?.querySelector<HTMLElement>(actOf(m.ref, 'delete'));
    void removeMemory(convId, m.ref, !!m.digest, () => focusIfLost(own)).then((gone) => {
      if (gone) ghosts.done(m.ref);
      else ghosts.drop(m.ref);
      /* 钮没了，焦点给列表；没删成的还在钮上 */
      focusIfLost(gone ? () => scroller.current : own);
    });
  };
  // 占位还在时不算空，它们收掉以后才写「尚无记忆」
  if (!slots.length && !list.groups.length) return <LateEmpty late={late} title="尚无记忆" />;
  return (
    <>
      <FoldRows
        label="记忆"
        items={slots.map((s) => {
          if (s.kind === 'ghost')
            return {
              key: s.ghost.ref,
              look: 'ghost',
              node: <GhostRow ghost={s.ghost} onLeave={() => ghosts.drop(s.ghost.ref)} />,
            };
          const m = s.item;
          return editing === m.ref
            ? { key: m.ref, look: 'edit', node: <MemoryEdit convId={convId} m={m} down={down} /> }
            : {
                key: m.ref,
                node: <MemoryRow convId={convId} m={m} down={down} onDelete={onDelete} />,
              };
        })}
      />
      {list.groups.length > 0 && <FromGroups groups={list.groups} />}
    </>
  );
}
