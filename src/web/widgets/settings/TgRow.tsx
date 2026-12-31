import { useEffect } from 'react';
import { storedValue } from '../../model/about-rules';
import { groupChats, knownChats, listChats } from '../../model/chats-rules';
import { db } from '../../model/db';
import { useBusRev } from '../../model/rev';
import { useSettings } from '../../model/settings';
import { CHATS, PRIVATE_USERS } from '../../model/settings-rules';
import { ensureGroups, ensureUsers, useGroups, useUsers } from '../../model/users';
import { nameOf, personOf } from '../../model/users-rules';
import { ChatAvatar } from './chat-parts';
import { Row } from './parts';
import { pickOf } from './pick';
import { RowError, RowMark } from './rows';
import { SINGLE_PICK } from './schema';
import type { FieldDef } from './schema';
import { UserAvatar } from './user-parts';
import { UserPopover } from './UserPopover';

/* 点开才能改的一行：右边是概况，两份名单在第二层；只选一个人的两项在弹出的小面板里 */

/** 概况一律写存着的值（没存进去的值不写）；没存进去时标出来，原因在第二层里，只选一个人的写在行下面 */
export function TgRow({ f }: { f: FieldDef }) {
  const s = useSettings();
  if (!s.items[f.name]) return null;
  if (SINGLE_PICK.has(f.name)) {
    return (
      <Row
        name={f.label}
        desc={f.desc}
        data-key={f.name}
        error={<RowError name={f.name} label={f.label} />}
      >
        <UserPopover f={f}>
          <OneUser name={f.name} />
        </UserPopover>
      </Row>
    );
  }
  return (
    <Row
      name={f.label}
      desc={f.desc}
      pick={pickOf({ t: 'tg', name: f.name })}
      tags={<RowMark name={f.name} />}
    >
      <span className="set-fact">{f.name === CHATS ? <Chats /> : <Users />}</span>
    </Row>
  );
}

/** 最多叠几个头像 */
const STACK = 5;

const useNames = (): Record<string, string> => {
  const item = useSettings().items[PRIVATE_USERS];
  return item?.kind === 'ids' ? (item.names ?? {}) : {};
};

/** 钮上写的那个人；没有时写「未设置」 */
function OneUser({ name }: { name: string }) {
  const s = useSettings();
  const { users } = useUsers();
  const names = useNames();
  useEffect(ensureUsers, []);
  const id = String(storedValue(s.items, name) ?? '');
  if (!id) return <span className="us-one-none">未设置</span>;
  const p = personOf(id, users, names);
  return (
    <>
      <UserAvatar p={p} size={24} />
      <span className="us-one">{nameOf(p)}</span>
    </>
  );
}

function Users() {
  const s = useSettings();
  const { users } = useUsers();
  const names = useNames();
  useEffect(ensureUsers, []);
  const ids = (storedValue(s.items, PRIVATE_USERS) as string[] | undefined) ?? [];
  return (
    <>
      {ids.length > 0 && (
        <span className="us-stack">
          {ids.slice(0, STACK).map((id) => (
            <UserAvatar key={id} p={personOf(id, users, names)} size={26} />
          ))}
        </span>
      )}
      {ids.length} 人
    </>
  );
}

function Chats() {
  const s = useSettings();
  useBusRev(['conv:add', 'conv:update', 'conv:remove', 'data:reset']);
  const { groups } = useGroups();
  useEffect(ensureGroups, []);
  const item = s.items[CHATS];
  const { chosen } = listChats({
    chats: groupChats(groups, db.conversations),
    known: knownChats(db.conversations),
    names: item?.kind === 'ids' ? (item.names ?? {}) : {},
    allowed: (storedValue(s.items, CHATS) as string[] | undefined) ?? [],
    q: '',
  });
  return (
    <>
      {chosen.length > 0 && (
        <span className="us-stack">
          {chosen.slice(0, STACK).map((c) => (
            <ChatAvatar key={c.id} c={c} size={26} />
          ))}
        </span>
      )}
      {chosen.length} 个
    </>
  );
}
