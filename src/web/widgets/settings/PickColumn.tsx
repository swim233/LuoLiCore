import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, IconButton } from '@luoli/ui/controls';
import { IconPlus, IconX } from '@luoli/ui/icons';
import { nextPages, shownCount } from '../../model/users-rules';
import { DetailShell } from './Detail';
import { SecBlock } from './parts';
import { DetailSpin } from './rows';

/* 右栏里从名单里选（允许私聊的用户、允许的群）：上面是已经选的，点「×」移出；下面是可添加的，点「+」添加，
   搜一个名单里没有的 id 时能直接添加。名单、搜索和每一行写什么由外面给。 */

/** 点过的钮随那一行挪走以后焦点会落到页面上：带到同一节同一位置的钮，没有了（或本来不在行里，如「重试」）就回搜索框 */
function useKeepFocus() {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<{ el: Element; sec?: string; i: number } | null>(null);
  const onFocus = (e: { target: Element }) => {
    const sec = e.target.closest<HTMLElement>('[data-lines]');
    last.current = {
      el: e.target,
      sec: sec?.dataset.lines,
      i: sec ? [...sec.querySelectorAll('button')].indexOf(e.target as HTMLButtonElement) : 0,
    };
  };
  useLayoutEffect(() => {
    const was = last.current;
    if (!was || was.el.isConnected || document.activeElement !== document.body) return;
    const buttons = was.sec
      ? root.current?.querySelectorAll<HTMLElement>(`[data-lines="${was.sec}"] button`)
      : undefined;
    const to =
      buttons?.[Math.min(was.i, buttons.length - 1)] ??
      root.current?.querySelector<HTMLElement>('.us-search input');
    to?.focus({ preventScroll: true });
  });
  return { root, onFocus };
}

export function PickColumn<T extends { id: string }>({
  setting,
  title,
  desc,
  bar,
  searchKey,
  searching,
  chosen,
  rest,
  newItem,
  unit,
  restNote,
  addLabel,
  ready,
  down,
  status,
  nameOf,
  info,
  onAdd,
  onDrop,
}: {
  /** 设置的名字：保存中的转圈看它 */
  setting: string;
  title: string;
  desc?: ReactNode;
  /** 搜索框（和筛选） */
  bar: ReactNode;
  /** 搜的、筛的合起来；变了以后「显示更多」从头算 */
  searchKey: string;
  searching: boolean;
  /** 已经选着的里面搜索、筛选以后还列的 */
  chosen: T[];
  /** 可添加的 */
  rest: T[];
  /** 能按 id 直接添加的那一个 */
  newItem?: T;
  unit: '人' | '个';
  /** 「添加」那一节的说明，n 是可添加的个数 */
  restNote: (n: number) => string;
  /** 可添加的那一行上钮的提示 */
  addLabel: string;
  /** 名单取到了没有 */
  ready: boolean;
  down: boolean;
  /** 名单下面的话；empty 是可添加的一个都没有 */
  status: (empty: boolean) => ReactNode;
  nameOf: (item: T) => string;
  info: (item: T) => ReactNode;
  onAdd: (item: T) => void;
  onDrop: (item: T) => void;
}) {
  const [paged, setPaged] = useState({ key: searchKey, n: 0 });
  if (paged.key !== searchKey) setPaged({ key: searchKey, n: 0 });
  const pages = paged.key === searchKey ? paged.n : 0;
  const focus = useKeepFocus();
  const shown = ready ? rest.slice(0, shownCount(pages, searching)) : [];

  const line = (item: T, action: string, icon: ReactNode, onClick: () => void) => (
    <div className="us-line" key={item.id}>
      {info(item)}
      <IconButton
        aria-label={`${action} ${nameOf(item)}`}
        title={action}
        disabled={down}
        onClick={onClick}
      >
        {icon}
      </IconButton>
    </div>
  );

  return (
    <DetailShell title={title} extra={<DetailSpin name={setting} bare />}>
      <div className="us-pick" ref={focus.root} onFocus={focus.onFocus}>
        {desc && <p className="set-about-desc">{desc}</p>}
        <div className="us-pickbar">{bar}</div>
        {(chosen.length > 0 || !searching) && (
          <SecBlock title="已允许" note={`${chosen.length} ${unit}`}>
            {chosen.length ? (
              <div className="us-lines" data-lines="chosen">
                {chosen.map((x) => line(x, '移出白名单', <IconX />, () => onDrop(x)))}
              </div>
            ) : (
              <p className="us-none">尚未添加。</p>
            )}
          </SecBlock>
        )}
        {/* 0 个时说明不写：直接添加 id 的那一行就在下面 */}
        <SecBlock title="添加" note={ready && rest.length ? restNote(rest.length) : undefined}>
          <div className="us-lines" data-lines="rest">
            {newItem && line(newItem, '按 id 添加', <IconPlus />, () => onAdd(newItem))}
            {shown.map((x) => line(x, addLabel, <IconPlus />, () => onAdd(x)))}
          </div>
          {/* 搜到的在上面已经选着时不写「搜不到」 */}
          {status(!rest.length && !newItem && !(searching && chosen.length))}
          {ready && shown.length < rest.length && (
            <Button
              variant="ghost"
              size="sm"
              className="us-more"
              onClick={() => setPaged({ key: searchKey, n: nextPages(pages, searching) })}
            >
              显示更多
            </Button>
          )}
        </SecBlock>
      </div>
    </DetailShell>
  );
}
