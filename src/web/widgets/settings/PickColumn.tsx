import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, IconButton } from '@luoli/ui/controls';
import { IconPlus, IconX } from '@luoli/ui/icons';
import { useSettings } from '../../model/settings';
import { nextPages, shownCount } from '../../model/users-rules';
import { Mark, SecBlock, useLate } from './parts';
import { PageHead } from './Stage';

/* 第二层里的名单（允许私聊的用户、允许的群）：左边是已经允许的，点叉移出；右边是可添加的，点加号添加。一个可添加的都没有时
   只剩左边一栏；搜一个名单里没有的 id 时能直接添加。名单、搜索和每一行写什么由外面给。样式在 styles/users.css */

const LINE_BTN = '.us-line button';

/**
 * 点过的钮随那一行挪走以后焦点会落空：带到同一节同一位置的钮，没有了（或本来不在行里，如「重试」）就回搜索框；
 * 用鼠标点的不送进搜索框，给这一页自己
 */
function useKeepFocus() {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<{ el: Element; sec: Element | null; i: number; byKey: boolean } | null>(null);
  const onFocus = ({ target }: { target: Element }) => {
    const sec = target.closest(LINE_BTN) && target.closest('.set-sec');
    last.current = {
      el: target,
      sec,
      i: sec ? [...sec.querySelectorAll(LINE_BTN)].indexOf(target) : 0,
      byKey: target.matches(':focus-visible'),
    };
  };
  useLayoutEffect(() => {
    const was = last.current;
    if (!was || was.el.isConnected || document.activeElement !== document.body) return;
    const btns = was.sec?.isConnected ? was.sec.querySelectorAll<HTMLElement>(LINE_BTN) : [];
    const to =
      btns[Math.min(was.i, btns.length - 1)] ??
      (was.byKey
        ? root.current?.querySelector<HTMLElement>('.us-search input')
        : root.current?.closest<HTMLElement>('.set-page'));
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
  count,
  chosen,
  spare,
  rest,
  newItem,
  newIcon,
  newLabel,
  unit,
  restNote,
  addLabel,
  none,
  idHint,
  load,
  down,
  nameOf,
  info,
  onAdd,
  onDrop,
}: {
  /** 设置的名字：「保存中」看它 */
  setting: string;
  title: string;
  desc?: ReactNode;
  /** 搜索框（和筛选） */
  bar: ReactNode;
  /** 搜的、筛的合起来；变了以后「显示更多」从头算 */
  searchKey: string;
  searching: boolean;
  /** 一共允许了几个；chosen 是里面搜索、筛选以后还列的 */
  count: number;
  chosen: T[];
  /** 一共有几个可添加；rest 是里面搜索、筛选以后还列的 */
  spare: number;
  rest: T[];
  /** 能按 id 直接添加的那一个 */
  newItem?: T;
  newIcon: ReactNode;
  newLabel: string;
  unit: '人' | '个';
  /** 「添加」那一节的说明，n 是可添加的个数 */
  restNote: (n: number) => string;
  /** 可添加的那一行上钮的提示 */
  addLabel: string;
  /** 搜不到时的一句、怎么按 id 添加的一句 */
  none: string;
  idHint: string;
  /** 名单还没取到时可添加的那一节里写什么（加载中、读取失败）；取到了是 null */
  load: ReactNode;
  down: boolean;
  nameOf: (item: T) => string;
  info: (item: T) => ReactNode;
  onAdd: (item: T) => void;
  onDrop: (item: T) => void;
}) {
  const [paged, setPaged] = useState({ key: searchKey, n: 0 });
  if (paged.key !== searchKey) setPaged({ key: searchKey, n: 0 });
  const pages = paged.key === searchKey ? paged.n : 0;
  const focus = useKeepFocus();
  const saving = useLate(!!useSettings().busy[setting]);
  const shown = load ? [] : rest.slice(0, shownCount(pages, searching));
  const alone = !load && !spare;

  const line = (item: T, action: string, icon: ReactNode, onClick: () => void) => (
    <div className="set-row us-line" key={item.id}>
      <div className="set-row-main">
        {info(item)}
        <IconButton
          size="sm"
          aria-label={`${action} ${nameOf(item)}`}
          title={action}
          disabled={down}
          onClick={onClick}
        >
          {icon}
        </IconButton>
      </div>
    </div>
  );

  return (
    <>
      <PageHead title={title}>{saving && <Mark spin>保存中</Mark>}</PageHead>
      <div className="set-in" data-list="" ref={focus.root} onFocus={focus.onFocus}>
        {desc && <p className="us-tip">{desc}</p>}
        <div className="us-bar">{bar}</div>
        {alone && <p className="us-tip">{idHint}</p>}
        <div className={alone ? 'us-one-col' : 'set-cols us-cols'}>
          <SecBlock title={`已允许 ${count} ${unit}`}>
            {chosen.map((x) => line(x, '移出白名单', <IconX />, () => onDrop(x)))}
            {!chosen.length && <p className="set-quiet">{searching ? none : '尚未添加。'}</p>}
          </SecBlock>
          {(!alone || newItem) && (
            <SecBlock
              title="添加"
              // 0 个时说明不写：直接添加 id 的那一行就在下面
              aside={shown.length > 0 && <span className="us-note">{restNote(rest.length)}</span>}
            >
              {newItem && (
                <div className="set-row us-line" key={newItem.id}>
                  <div className="set-row-main">
                    <span className="us-newicon">{newIcon}</span>
                    <span className="us-who us-name">{nameOf(newItem)}</span>
                    <Button disabled={down} onClick={() => onAdd(newItem)}>
                      {newLabel}
                    </Button>
                  </div>
                </div>
              )}
              {shown.map((x) => line(x, addLabel, <IconPlus />, () => onAdd(x)))}
              {load}
              {!load && !newItem && !rest.length && <p className="set-quiet">{idHint}</p>}
              {shown.length < rest.length && !load && (
                <div className="us-more">
                  <Button
                    onClick={() => setPaged({ key: searchKey, n: nextPages(pages, searching) })}
                  >
                    显示更多
                  </Button>
                </div>
              )}
            </SecBlock>
          )}
        </div>
      </div>
    </>
  );
}
