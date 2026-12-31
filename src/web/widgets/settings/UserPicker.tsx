import { useState } from 'react';
import { useBusRev } from '../../model/rev';
import { db } from '../../model/db';
import { PRIVATE_USERS } from '../../model/settings-rules';
import { loadUsers, setAllowedUser } from '../../model/users';
import { CONTACTED, convOptions, isContacted, nameOf, personOf } from '../../model/users-rules';
import type { Person } from '../../model/users-rules';
import { IconUser } from './icons';
import { PickColumn } from './PickColumn';
import { LoadStatus, useUserList } from './pick-shared';
import { fieldOf } from './schema';
import { ConvFilter, PersonInfo, PickSearch, USER_SEARCH } from './user-parts';

/* 允许私聊的用户：从发过言或私聊过的用户里搜索、筛选、添加 */

export function UserPicker() {
  // 群名从会话列表里找
  useBusRev(['conv:add', 'conv:update', 'conv:remove', 'data:reset']);
  const [q, setQ] = useState('');
  const [conv, setConv] = useState('');
  const { chosen, seen, rest, newId, allowed, users, names, load, loaded, down } = useUserList(
    PRIVATE_USERS,
    q,
    conv,
  );
  const searching = !!q.trim() || !!conv;
  const hit = fieldOf(PRIVATE_USERS);
  if (!hit) return null;
  const groups = convOptions(users, (id) => {
    const c = db.conv(id);
    return c?.kind === 'group' ? c.title : undefined;
  });

  return (
    <PickColumn<Person>
      setting={PRIVATE_USERS}
      title={hit.f.label}
      desc={hit.f.desc}
      bar={
        <>
          <PickSearch {...USER_SEARCH} onSearch={setQ} />
          <ConvFilter
            groups={groups}
            contacted={users.filter((u) => isContacted(u, allowed)).length}
            value={conv}
            onChange={setConv}
          />
        </>
      }
      searchKey={`${q.trim()}\n${conv}`}
      searching={searching}
      count={chosen.length}
      chosen={seen}
      spare={users.filter((u) => !allowed.includes(u.id)).length}
      rest={rest}
      newItem={newId ? personOf(newId, users, names) : undefined}
      newIcon={<IconUser />}
      newLabel="按 id 添加"
      unit="人"
      restNote={(n) => `${conv === CONTACTED ? '' : '发过言或'}私聊过的用户，${n} 人`}
      addLabel="允许私聊"
      none="无符合条件的用户"
      idHint="可输入完整的用户 id 添加。"
      load={!loaded && <LoadStatus load={load} down={down} onRetry={() => void loadUsers()} />}
      down={down}
      nameOf={nameOf}
      info={(p) => (
        <PersonInfo p={p} q={q} loaded={loaded} contacted={isContacted(p.user, allowed)} />
      )}
      onAdd={(p) => setAllowedUser(p.id, nameOf(p), true)}
      onDrop={(p) => setAllowedUser(p.id, nameOf(p), false)}
    />
  );
}
