import { Button } from '@luoli/ui/controls';
import { storedValue } from '../../model/about-rules';
import { useSettings } from '../../model/settings';
import { PRIVATE_USERS } from '../../model/settings-rules';
import { useUsers } from '../../model/users';
import { nameOf, personOf } from '../../model/users-rules';
import { PersonInfo } from './user-parts';

/* 小面板顶上那一行：现在设着的人和「撤销」；没设时没有这一行。写的和钮上一样，是存着的值 */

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
  if (!id) return null;
  const item = s.items[PRIVATE_USERS];
  const p = personOf(id, users, item?.kind === 'ids' ? (item.names ?? {}) : {});
  const who = nameOf(p);
  return (
    <div
      className="us-hd"
      // 点这一行时焦点留在搜索框：双击钮打开时第二下正落在「撤销」上，焦点到了它那里，接着按回车就是撤销
      onMouseDown={(e) => {
        if (!(e.target as Element).closest('.us-sub')) e.preventDefault();
      }}
    >
      <PersonInfo p={p} q="" loaded={load === 'ready'} />
      <Button
        className="us-revoke"
        aria-label={`撤销${label} ${who}`}
        disabled={disabled}
        onClick={(e) => onRevoke(who, e.detail > 0)}
      >
        撤销
      </Button>
    </div>
  );
}
