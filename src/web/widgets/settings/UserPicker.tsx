import { useState } from 'react';
import { useBusRev } from '../../model/rev';
import { db } from '../../model/db';
import { PRIVATE_USERS } from '../../model/settings-rules';
import { setAllowedUser } from '../../model/users';
import { CONTACTED, convOptions, isContacted, nameOf, personOf } from '../../model/users-rules';
import type { Person } from '../../model/users-rules';
import { PickColumn } from './PickColumn';
import { ListStatus, useUserList } from './pick-shared';
import { fieldOf } from './schema';
import { ConvFilter, PersonInfo, PickSearch, USER_SEARCH } from './user-parts';

/* 右栏里选允许私聊的用户：从发过言或私聊过的用户里搜索、筛选、添加 */

export function UserPicker() {
  // 群名从会话列表里找
  useBusRev(['conv:add', 'conv:update', 'conv:remove', 'data:reset']);
  const [q, setQ] = useState('');
  const [conv, setConv] = useState('');
  const { seen, rest, newId, allowed, users, names, load, loaded, down } = useUserList(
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
      chosen={seen}
      rest={rest}
      newItem={newId ? personOf(newId, users, names) : undefined}
      unit="人"
      restNote={(n) => `${conv === CONTACTED ? '' : '发过言或'}私聊过的用户，${n} 人`}
      addLabel="允许私聊"
      ready={loaded}
      down={down}
      status={(empty) => (
        <ListStatus load={load} down={down} role="allowed" empty={empty} searching={searching} />
      )}
      nameOf={nameOf}
      info={(p) => (
        <PersonInfo p={p} q={q} loaded={loaded} contacted={isContacted(p.user, allowed)} />
      )}
      onAdd={(p) => setAllowedUser(p.id, nameOf(p), true)}
      onDrop={(p) => setAllowedUser(p.id, nameOf(p), false)}
    />
  );
}
