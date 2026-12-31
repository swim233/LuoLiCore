import { useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, Ref } from 'react';
import { Badge, IconButton, SlideMark } from '@luoli/ui/controls';
import { IconChevronLeft } from '@luoli/ui/icons';
import { motionOn } from '@luoli/ui/motion';
import { useDraftCount } from '../../model/drafts';
import { closeDetail, viewGroup } from '../../model/settings-nav';
import { closeFull } from '../../state/actions';
import { glide, spotOf } from './glide';
import type { Glide, Spot } from './glide';
import { GROUPS, NAV_CAPTIONS } from './schema';
import type { GroupDef } from './schema';

/* 设置窗里固定的两块：左边的分组栏，右边最上面的标题栏。窗自己的「设置」两个字和叉是外壳的（shell/ViewLayer.tsx） */

/** 双击空处收回窗口，和别的整页一样；两下都要按在空处：连点「返回」时第二下落在这里不算 */
function useTwiceToClose(empty: (e: MouseEvent) => boolean) {
  const blank = useRef(false);
  return {
    onMouseDown: (e: MouseEvent) => {
      if (e.detail < 2) blank.current = empty(e);
    },
    onDoubleClick: (e: MouseEvent) => {
      if (blank.current && empty(e)) void closeFull();
    },
  };
}

/* ---------- 分组栏 ---------- */

/** 名字后面有没生效的草稿时标出数目（来源的接口、提示词的编辑） */
function NavItem({ g, on }: { g: GroupDef; on: boolean }) {
  const n = useDraftCount(g.id);
  return (
    <button
      type="button"
      className="set-navi"
      aria-pressed={on}
      aria-label={n > 0 ? `${g.name}，${n} 项修改尚未保存` : undefined}
      onClick={() => viewGroup(g.id)}
    >
      {g.name}
      {n > 0 && <Badge title={`${n} 项修改尚未保存`}>{n}</Badge>}
    </button>
  );
}

export function SettingsNav({ group }: { group: string }) {
  const el = useRef<HTMLDivElement>(null);
  /* 窗口矮时这一列自己滚：选中的那一个要看得见。只滚这一列，不用 scrollIntoView：打开时外框还只有按钮大，它会把外框也滚了，整页的字先竖后横地挪 */
  useLayoutEffect(() => {
    const nav = el.current!;
    const on = nav.querySelector('[aria-pressed="true"]')?.getBoundingClientRect();
    if (!on || nav.scrollHeight <= nav.clientHeight) return;
    const box = nav.getBoundingClientRect();
    nav.scrollTop += Math.min(0, on.top - box.top) + Math.max(0, on.bottom - box.bottom);
  }, [group]);
  /* 分组上面写着「设置」的那一条 */
  const twice = useTwiceToClose((e) => e.target === e.currentTarget);
  return (
    <nav className="set-side" aria-label="设置分组" {...twice}>
      <div className="set-nav" ref={el}>
        <SlideMark />
        {(['browser', 'server', 'info'] as const).map((scope) => (
          <div key={scope} role="group" aria-label={NAV_CAPTIONS[scope]}>
            <small aria-hidden="true">{NAV_CAPTIONS[scope]}</small>
            {GROUPS.filter((g) => g.scope === scope).map((g) => (
              <NavItem key={g.id} g={g} on={g.id === group} />
            ))}
          </div>
        ))}
      </div>
    </nav>
  );
}

/* ---------- 标题栏 ---------- */

/** 返回钮藏着时在左边多远；收走用多久（毫秒） */
const BACK_LEFT = -14;
const BACK_MS = 160;
const REST: Spot = { left: 0, top: 0, opacity: 1 };

/**
 * 停在列表时是分组名；进了第二层，返回钮滑进来，分组名让开它的位置、变成能点的，后面接这一项的名称（各页自己画，见 Stage.tsx 的 PageHead）。
 * 两样都从眼下的位置接着走，换分组时直接到位
 */
export function SettingsHead({
  g,
  deep,
  slot,
}: {
  g: GroupDef;
  deep: boolean;
  slot: Ref<HTMLDivElement>;
}) {
  const name = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const was = useRef<{ left: number; group: string; deep: boolean } | null>(null);
  /* 正在走的：分组名、返回钮。返回钮收走得快，各记各的 */
  const moving = useRef<Glide | null>(null);
  const arrowing = useRef<Glide | null>(null);
  /* 正在让开、收回：颜色跟着位移一起走，停下以后才按悬停的快慢 */
  const [turning, setTurning] = useState(false);
  const [shown, setShown] = useState({ deep, group: g.id });
  if (shown.deep !== deep || shown.group !== g.id) {
    setShown({ deep, group: g.id });
    setTurning(shown.group === g.id && motionOn());
  }
  useLayoutEffect(() => {
    const word = name.current!;
    const arrow = back.current!;
    const at = spotOf(word);
    const hidden = { left: BACK_LEFT, top: 0, opacity: 0 };
    const from = arrowing.current ? spotOf(arrow) : deep ? hidden : REST;
    moving.current?.cancel();
    arrowing.current?.cancel();
    moving.current = arrowing.current = null;
    const left = word.offsetLeft;
    const last = was.current;
    was.current = { left, group: g.id, deep };
    if (!last || last.group !== g.id || last.deep === deep || !motionOn()) return;
    moving.current = glide(word, { ...REST, left: last.left + at.left - left }, REST, {
      then: () => {
        moving.current = null;
        setTurning(false);
      },
    });
    arrowing.current = glide(arrow, from, deep ? REST : hidden, {
      leaveMs: deep ? undefined : BACK_MS,
      then: () => {
        arrowing.current?.cancel();
        arrowing.current = null;
      },
    });
  }, [deep, g.id]);
  const twice = useTwiceToClose((e) => !(e.target as Element).closest('button'));
  return (
    <header
      className="set-head"
      data-deep={deep ? '' : undefined}
      data-turning={turning ? '' : undefined}
      {...twice}
    >
      <IconButton
        ref={back}
        className="set-back"
        aria-label={`返回${g.name}`}
        title="返回（Esc）"
        inert={!deep}
        onClick={closeDetail}
      >
        <IconChevronLeft />
      </IconButton>
      <h2 className="set-gname" ref={name}>
        {deep ? (
          <button type="button" className="set-crumb" onClick={closeDetail}>
            {g.name}
          </button>
        ) : (
          g.name
        )}
      </h2>
      <div className="set-head-slot" ref={slot} />
    </header>
  );
}
