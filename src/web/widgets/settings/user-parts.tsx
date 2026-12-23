import { useState } from 'react';
import type { InputHTMLAttributes, ReactNode, Ref } from 'react';
import { colorOf } from '@luoli/ui/chat';
import { Avatar } from '@luoli/ui/controls';
import { Input, Select } from '@luoli/ui/forms';
import { IconSearch } from '@luoli/ui/icons';
import { KindTag } from '../../components/ConvName';
import { useSpeakerAvatar } from '../../model/avatars';
import { CONTACTED, nameOf } from '../../model/users-rules';
import type { Person } from '../../model/users-rules';

/* 选人、选群用的零件：头像、一个人的那两行、命中的字标亮、搜索框、按群筛选。样式在 styles/users.css */

export function UserAvatar({ p, size }: { p: Person; size: 22 | 28 }) {
  const src = useSpeakerAvatar('telegram', p.id);
  const known = !!(p.user || p.name);
  return (
    <Avatar
      size={size}
      name={nameOf(p)}
      src={src}
      mark={known ? undefined : '?'}
      color={known ? colorOf(p.id) : 'var(--ll-fg-dim)'}
      aria-hidden="true"
    />
  );
}

/** 搜索命中的那几个字标亮。用户名带着 @，搜的时候带不带都算 */
export function Hit({ text, q }: { text: string; q: string }) {
  const s = q.trim().toLowerCase();
  const i = s ? text.toLowerCase().indexOf(s) : -1;
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark className="us-hit">{text.slice(i, i + s.length)}</mark>
      {text.slice(i + s.length)}
    </>
  );
}

/** 一个人：头像，名字，下面一行用户名、id。loaded：名单取到了没有，没取到时不能说一个人「尚无发言记录」；
    contacted：名字后面标「私聊过」 */
export function PersonInfo({
  p,
  q,
  loaded,
  contacted,
}: {
  p: Person;
  q: string;
  loaded: boolean;
  contacted?: boolean;
}) {
  const name = nameOf(p);
  const idOnly = !p.user && !p.name;
  const sub: ReactNode[] = [];
  if (p.user?.username)
    sub.push(
      <span key="at">
        <Hit text={p.user.username} q={q} />
      </span>,
    );
  if (!idOnly)
    sub.push(
      <span key="id" className="us-id">
        <Hit text={p.id} q={q} />
      </span>,
    );
  if (!p.user && loaded) sub.push(<span key="none">尚无发言记录</span>);
  return (
    <>
      <UserAvatar p={p} size={28} />
      <div className="us-who">
        <div className="us-nameline">
          <div className={idOnly ? 'us-name us-id' : 'us-name'} title={name}>
            <Hit text={name} q={q} />
          </div>
          {contacted && (
            <KindTag kind="private" text="私聊过" hint="发来过私聊，因不在白名单中未回复" />
          )}
        </div>
        <div className="us-sub">{sub}</div>
      </div>
    </>
  );
}

/** 搜用户时搜索框上的字 */
export const USER_SEARCH = { label: '搜索用户', placeholder: '搜索显示名、@用户名或 id' };

/** 搜索框：输入法组词时不搜；框里有字时 Esc 只清空，不往外传（右栏、小面板、全屏不动）。小面板的上下键、回车经 onKeyDown */
export function PickSearch({
  label,
  placeholder,
  onSearch,
  onKeyDown,
  ref,
  ...rest
}: {
  label: string;
  placeholder: string;
  onSearch: (q: string) => void;
  ref?: Ref<HTMLInputElement>;
} & Pick<
  InputHTMLAttributes<HTMLInputElement>,
  'onKeyDown' | 'role' | 'aria-expanded' | 'aria-controls' | 'aria-activedescendant'
>) {
  const [text, setText] = useState('');
  const [composing, setComposing] = useState(false);
  const change = (t: string) => {
    setText(t);
    if (!composing) onSearch(t);
  };
  return (
    <Input
      ref={ref}
      className="us-search"
      aria-label={label}
      placeholder={placeholder}
      leading={<IconSearch />}
      spellCheck={false}
      autoComplete="off"
      clearable
      value={text}
      onValueChange={change}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={(e) => {
        setComposing(false);
        onSearch(e.currentTarget.value);
      }}
      onKeyDown={(e) => {
        // 组词中的键是给输入法的
        if (e.nativeEvent.isComposing) {
          e.stopPropagation();
          return;
        }
        if (e.key === 'Escape' && text) {
          e.preventDefault();
          e.stopPropagation();
          setText('');
          onSearch('');
          return;
        }
        onKeyDown?.(e);
      }}
      {...rest}
    />
  );
}

/** 筛选：全部、私聊过的（没有时不列；正选着时留着，添加完最后一个也还看得到选的是哪一项）、各个群，后面是人数。
    value 是空串时是全部 */
export function ConvFilter({
  groups,
  contacted,
  value,
  onChange,
}: {
  groups: readonly { id: string; title: string; n: number }[];
  contacted: number;
  value: string;
  onChange: (id: string) => void;
}) {
  const options = [
    { value: 'all', label: '全部用户' },
    ...(contacted || value === CONTACTED
      ? [{ value: CONTACTED, label: '私聊过的用户', hint: String(contacted) }]
      : []),
    ...groups.map((g) => ({ value: g.id, label: g.title, hint: String(g.n) })),
  ];
  return (
    <Select
      className="us-conv"
      aria-label="筛选"
      options={options}
      value={value || 'all'}
      onValueChange={(v) => onChange(!v || v === 'all' ? '' : v)}
    />
  );
}
