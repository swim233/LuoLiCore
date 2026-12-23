import { Button, Chevron, Tag } from '@luoli/ui/controls';
import { storedValue } from '../../model/about-rules';
import { useSettings } from '../../model/settings';
import { PRIVATE_USERS } from '../../model/settings-rules';
import { useUsers } from '../../model/users';
import { nameOf, personOf } from '../../model/users-rules';
import { UserAvatar } from './user-parts';

/* 小面板顶上那一行：现在设着的人（头像、名字、id、@用户名）和「撤销」。它是长开的头：收着时和钮上写的一样，展开时跟着面
   变宽、变高（库的 headWide），样子跟着 --ll-grow-s 走，在 styles/users.css。写的和钮上一样，是存着的值 */

export function PickHead({
  name,
  label,
  disabled,
  onRevoke,
}: {
  name: string;
  label: string;
  disabled: boolean;
  onRevoke: (who: string, byPointer: boolean) => void;
}) {
  const s = useSettings();
  const { users, load } = useUsers();
  const id = String(storedValue(s.items, name) ?? '');
  const item = s.items[PRIVATE_USERS];
  const p = personOf(id, users, item?.kind === 'ids' ? (item.names ?? {}) : {});
  const who = nameOf(p);
  // 只有 id（没有记录、没有会话名称）：第一行就是 id，下面不再写一遍
  const idOnly = !p.user && !p.name;
  return (
    <div
      className="us-hd"
      data-empty={id ? undefined : ''}
      // 点这一行时焦点留在搜索框：双击钮打开时第二下正落在「撤销」上，焦点到了它那里，接着按回车就是撤销。id 要能选中，不管
      onMouseDown={(e) => {
        if (!(e.target as Element).closest('.us-uid')) e.preventDefault();
      }}
    >
      {id ? (
        <>
          <UserAvatar p={p} size={22} />
          <span className="us-hd-text">
            <span className={idOnly ? 'us-hd-name us-id' : 'us-hd-name'} title={who}>
              {who}
            </span>
            <span className="us-hd-sub">
              {idOnly ? (
                load === 'ready' && <span className="us-hd-at">尚无发言记录</span>
              ) : (
                <>
                  <Tag tone="accent" className="us-uid">
                    {id}
                  </Tag>
                  {p.user?.username && <span className="us-hd-at">{p.user.username}</span>}
                </>
              )}
            </span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="us-revoke"
            aria-label={`撤销${label} ${who}`}
            disabled={disabled}
            onClick={(e) => onRevoke(who, e.detail > 0)}
          >
            撤销
          </Button>
        </>
      ) : (
        <span className="us-hd-none">未设置</span>
      )}
      <Chevron dir="down" className="ll-dd-chev us-hd-chev" />
    </div>
  );
}
