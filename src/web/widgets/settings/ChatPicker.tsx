import { useEffect, useState } from 'react';
import { chatName, groupChats, knownChats, listChats } from '../../model/chats-rules';
import type { Chat } from '../../model/chats-rules';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { useSettings, valueOf } from '../../model/settings';
import { CHATS } from '../../model/settings-rules';
import { loadGroups, setAllowedChat, useGroups } from '../../model/users';
import { ChatInfo } from './chat-parts';
import { IconUsers } from './icons';
import { PickColumn } from './PickColumn';
import { LoadStatus } from './pick-shared';
import { fieldOf } from './schema';
import { PickSearch } from './user-parts';

/* 允许的群：从 bot 所在的群里搜索、添加 */

export function ChatPicker() {
  const s = useSettings();
  useBusRev(['conv:add', 'conv:update', 'conv:remove', 'data:reset']);
  const [q, setQ] = useState('');
  const down = useLinkPhase() === 'down';
  const { load, groups } = useGroups();
  useEffect(() => void loadGroups(), []);
  const hit = fieldOf(CHATS);
  if (!hit) return null;
  const item = s.items[CHATS];
  const names = item?.kind === 'ids' ? (item.names ?? {}) : {};
  const allowed = (valueOf(s, CHATS) as string[] | undefined) ?? [];
  const chats = groupChats(groups, db.conversations);
  const { chosen, seen, rest, newId } = listChats({
    chats,
    known: knownChats(db.conversations),
    names,
    allowed,
    q,
  });

  return (
    <PickColumn<Chat>
      setting={CHATS}
      title={hit.f.label}
      desc={hit.f.desc}
      bar={<PickSearch label="搜索群" placeholder="搜索群名或 id" onSearch={setQ} />}
      searchKey={q.trim()}
      searching={!!q.trim()}
      count={chosen.length}
      chosen={seen}
      spare={chats.filter((c) => !allowed.includes(c.id)).length}
      rest={rest}
      newItem={newId ? { id: newId } : undefined}
      newIcon={<IconUsers />}
      newLabel="允许此群"
      unit="个"
      restNote={(n) => `洛璃所在的群，${n} 个`}
      addLabel="允许此群"
      none="无符合条件的群"
      idHint="可输入完整的群 id 添加。"
      load={
        load !== 'ready' && <LoadStatus load={load} down={down} onRetry={() => void loadGroups()} />
      }
      down={down}
      nameOf={chatName}
      info={(c) => <ChatInfo c={c} q={q} />}
      onAdd={(c) => setAllowedChat(c.id, chatName(c), true)}
      onDrop={(c) => setAllowedChat(c.id, chatName(c), false)}
    />
  );
}
