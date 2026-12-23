import { useEffect } from 'react';
import { SetRow } from '@luoli/ui/layout';
import { storedValue, tgSummary } from '../../model/about-rules';
import { groupChats, knownChats, listChats } from '../../model/chats-rules';
import { db } from '../../model/db';
import { useBusRev } from '../../model/rev';
import { useSettings } from '../../model/settings';
import { CHATS, PRIVATE_USERS } from '../../model/settings-rules';
import { ensureGroups, ensureUsers, useGroups, useUsers } from '../../model/users';
import { nameOf, personOf } from '../../model/users-rules';
import { ChatAvatar } from './chat-parts';
import { usePick } from './pick';
import { PickRow, RowMark } from './rows';
import { SINGLE_PICK, USER_PICK } from './schema';
import type { FieldDef } from './schema';
import { UserAvatar } from './user-parts';
import { UserPopover } from './UserPopover';

/* 点开才能改的一行：中栏只有概况，编辑控件在右栏（只选一个人的两项在弹出的小面板里） */

/** 概况一律写存着的值（没存进去的值不写）；这一项正在存、没存进去时概况前面标出来，原因在右栏里或底部 */
export function TgRow({ f }: { f: FieldDef }) {
  const s = useSettings();
  const pick = usePick({ t: 'tg', name: f.name });
  if (!s.items[f.name]) return null;
  if (SINGLE_PICK.has(f.name)) {
    return (
      <SetRow
        name={f.label}
        desc={f.desc}
        changed={s.items[f.name]?.source === 'file'}
        state={<RowMark name={f.name} />}
      >
        <UserPopover f={f}>
          <UserSummary name={f.name} />
        </UserPopover>
      </SetRow>
    );
  }
  return (
    <PickRow
      label={f.label}
      desc={f.name === 'LUOLI_TELEGRAM_ERROR_TEXT' ? undefined : f.desc}
      summary={
        f.name === CHATS ? (
          <ChatSummary />
        ) : USER_PICK.has(f.name) ? (
          <UserSummary name={f.name} />
        ) : (
          tgSummary(f.name, storedValue(s.items, f.name))
        )
      }
      state={<RowMark name={f.name} />}
      pick={pick}
      changed={s.items[f.name]?.source === 'file'}
    />
  );
}

/** 填用户 id 的三项的概况：白名单是叠着的头像（最多 5 个）加人数；另两项是头像加显示名 */
function UserSummary({ name }: { name: string }) {
  const s = useSettings();
  const { users } = useUsers();
  useEffect(ensureUsers, []);
  const list = s.items[PRIVATE_USERS];
  const names = list?.kind === 'ids' ? (list.names ?? {}) : {};
  if (name === PRIVATE_USERS) {
    const ids = (storedValue(s.items, name) as string[] | undefined) ?? [];
    return (
      <span className="us-summary">
        {ids.length > 0 && (
          <span className="us-stack">
            {ids.slice(0, 5).map((id) => (
              <UserAvatar key={id} p={personOf(id, users, names)} size={22} />
            ))}
          </span>
        )}
        {ids.length} 人
      </span>
    );
  }
  const id = String(storedValue(s.items, name) ?? '');
  if (!id) return <span className="us-summary-name">未设置</span>;
  const p = personOf(id, users, names);
  return (
    <span className="us-summary">
      <UserAvatar p={p} size={22} />
      <span className="us-summary-name">{nameOf(p)}</span>
    </span>
  );
}

/** 允许的群的概况：叠着的群头像（最多 5 个）加个数 */
function ChatSummary() {
  const s = useSettings();
  useBusRev(['conv:add', 'conv:update', 'conv:remove', 'data:reset']);
  const { groups } = useGroups();
  useEffect(ensureGroups, []);
  const item = s.items[CHATS];
  const names = item?.kind === 'ids' ? (item.names ?? {}) : {};
  const allowed = (storedValue(s.items, CHATS) as string[] | undefined) ?? [];
  const { chosen } = listChats({
    chats: groupChats(groups, db.conversations),
    known: knownChats(db.conversations),
    names,
    allowed,
    q: '',
  });
  return (
    <span className="us-summary">
      {chosen.length > 0 && (
        <span className="us-stack">
          {chosen.slice(0, 5).map((c) => (
            <ChatAvatar key={c.id} c={c} size={22} />
          ))}
        </span>
      )}
      {chosen.length} 个
    </span>
  );
}
