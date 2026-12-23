import { useEffect } from 'react';
import { Button, Empty } from '@luoli/ui/controls';
import { ReadFailed } from '../../components/ReadFailed';
import { useLinkPhase } from '../../model/link';
import { useSettings, valueOf } from '../../model/settings';
import { LOGIN_NOTIFY, OWNER, PRIVATE_USERS } from '../../model/settings-rules';
import { loadUsers, useUsers } from '../../model/users';
import { listOf, nameOf, personOf } from '../../model/users-rules';
import type { Role } from '../../model/users-rules';

/* 右栏和小面板选人共用的：要列哪些人、加载中和读取失败和没有结果 */

const ROLES: Record<string, Role> = {
  [PRIVATE_USERS]: 'allowed',
  [OWNER]: 'owner',
  [LOGIN_NOTIFY]: 'notify',
};

/** name 这一项、按 q 和 conv 要列的人。挂上时取一次名单 */
export function useUserList(name: string, q: string, conv: string) {
  const s = useSettings();
  const { users, load } = useUsers();
  const down = useLinkPhase() === 'down';
  useEffect(() => void loadUsers(), []);
  const role = ROLES[name]!;
  const item = s.items[PRIVATE_USERS];
  const names = item?.kind === 'ids' ? (item.names ?? {}) : {};
  const allowed = (valueOf(s, PRIVATE_USERS) as string[] | undefined) ?? [];
  const single = role === 'allowed' ? '' : String(valueOf(s, name) ?? '');
  return {
    ...listOf({ role, users, names, allowed, single, q, conv }),
    role,
    single,
    allowed,
    /** 现在选着的人的名字（只有一个人的两项） */
    current: single ? nameOf(personOf(single, users, names)) : '',
    users,
    names,
    load,
    loaded: load === 'ready',
    down,
  };
}

/** 一个都列不出来时的话：搜过才写「无符合条件的 …」（title），没搜过只写怎么添加（hint） */
export function NoneLeft({
  searching,
  title,
  hint,
}: {
  searching: boolean;
  title: string;
  hint: string;
}) {
  if (!searching) return <p className="us-none">{hint}</p>;
  return (
    <Empty flat title={title}>
      {hint}
    </Empty>
  );
}

/** 名单还没取到时下面的话：读取失败加「重试」（连不上时不给钮）、加载中 */
export function LoadStatus({
  load,
  down,
  onRetry,
}: {
  load: string;
  down: boolean;
  onRetry: () => void;
}) {
  if (load === 'error') {
    if (down) return <ReadFailed flat title="读取失败" />;
    return (
      <Empty
        flat
        title="读取失败"
        action={
          <Button size="sm" onClick={onRetry}>
            重试
          </Button>
        }
      />
    );
  }
  return <Empty flat title="加载中…" />;
}

/** 选人的名单下面的话：没取到时见 LoadStatus，取到了而一个都没有时说怎么添加。empty 是名单里一个都列不出来 */
export function ListStatus({
  load,
  down,
  role,
  empty,
  searching,
}: {
  load: string;
  down: boolean;
  role: Role;
  empty: boolean;
  searching: boolean;
}) {
  if (load !== 'ready')
    return <LoadStatus load={load} down={down} onRetry={() => void loadUsers()} />;
  if (!empty) return null;
  return (
    <NoneLeft
      searching={searching}
      title="无符合条件的用户"
      hint={role === 'notify' ? '仅可选择允许私聊的用户。' : '可输入完整的用户 id 添加。'}
    />
  );
}
