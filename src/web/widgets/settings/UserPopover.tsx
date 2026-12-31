import { useEffect, useId, useRef, useState } from 'react';
import type { Dispatch, KeyboardEvent, ReactNode, SetStateAction } from 'react';
import { IconCheck } from '@luoli/ui/icons';
import { ConfirmDialog, Popover, PopoverButton, PopoverContent } from '@luoli/ui/overlay';
import { KeptNames } from '../../components/Unbroken';
import { LOGIN_NOTIFY, OWNER } from '../../model/settings-rules';
import { useLinkPhase } from '../../model/link';
import { useSharing, watchSharing } from '../../model/memory-sharing';
import { ownerLeaveNote } from '../../model/memory-sharing-rules';
import { useSettings, valueOf } from '../../model/settings';
import { setSingle } from '../../model/users';
import { isContacted, nameOf, personOf, popRows, shownCount } from '../../model/users-rules';
import type { Person } from '../../model/users-rules';
import { PickHead } from './pick-head';
import { ListStatus, useUserList } from './pick-shared';
import type { FieldDef } from './schema';
import { PersonInfo, PickSearch, USER_SEARCH } from './user-parts';

/* 弹出的小面板里选一个人（所有者、登录通知）：点中栏那一行的值打开。焦点一直在搜索框，上下键移高亮、回车选、整行能点。
   选了就关；换所有者、撤销所有者先确认，确认框盖在小面板上面。 */

/** 要确认的那一次：换成谁（id 是空的就是撤销）。关的动画期间字还要在，开合另记 */
interface OwnerAsk {
  open: boolean;
  id: string;
  who: string;
}
const NO_ASK: OwnerAsk = { open: false, id: '', who: '' };

function OwnerConfirm({
  ask,
  current,
  onClose,
  onDone,
}: {
  ask: OwnerAsk;
  current: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  // 点了确认以后 current 马上换成新的人，框里的字照打开时的
  const was = useRef(current);
  if (!ask.open) was.current = current;
  // 合并记忆的状态：小面板一打开就取，确认框出来时多半已经有了
  const sharing = useSharing((s) => s.status);
  useEffect(watchSharing, []);
  // 收起的动画里说明不能变：只在开着时更新
  const text = useRef({ body: '', names: [] as string[] });
  if (ask.open) {
    const body =
      (ask.id
        ? `${was.current ? `当前为 ${was.current}。` : ''}更改后，${ask.who} 拥有最高权限，允许执行所有操作。`
        : '撤销后，群内的 /compact、/clear、/dismiss 与仅限所有者的指令无人可用。') +
      ownerLeaveNote(sharing, was.current, ask.id ? ask.who : '');
    text.current = { body, names: [was.current, ask.who] };
  }
  return (
    <ConfirmDialog
      open={ask.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={ask.id ? `将所有者设为 ${ask.who}？` : '撤销所有者？'}
      description={<KeptNames text={text.current.body} names={text.current.names} />}
      confirmLabel={ask.id ? '更改' : '撤销'}
      cancelLabel="返回"
      tone={ask.id ? undefined : 'danger'}
      // 最高权限：回车选人以后紧接着的一下、按住不放的连发，不能直接确认掉
      focusCancel
      onConfirm={() => {
        setSingle(OWNER, ask.id, ask.who);
        onDone?.();
      }}
    />
  );
}

function Panel({
  f,
  ask,
  setAsk,
  close,
}: {
  f: FieldDef;
  ask: OwnerAsk;
  setAsk: Dispatch<SetStateAction<OwnerAsk>>;
  close: () => void;
}) {
  const [q, setQ] = useState('');
  const [pages, setPages] = useState(1);
  // 高亮在第几行；-1 是还没有：刚打开时回车什么都不做
  const [at, setAt] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  // 只有键盘移高亮时跟着滚：鼠标移上去也改高亮，跟着滚的话名单会自己走
  const follow = useRef(false);
  const id = useId();
  const { role, single, current, allowed, users, names, load, loaded, down } = useUserList(
    f.name,
    q,
    '',
  );
  const found = popRows({ role, users, names, allowed, single, q });
  const { newId } = found;

  const shown = loaded ? found.rows.slice(0, shownCount(pages, true)) : [];
  const rows: Person[] = [...(newId ? [personOf(newId, users, names)] : []), ...shown];
  const active = Math.min(at, rows.length - 1);
  const more = () => {
    if (loaded && shown.length < found.rows.length) setPages(pages + 1);
  };
  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  });

  const choose = (p: Person) => {
    if (down) return;
    if (p.id === single) close();
    else if (role === 'owner') setAsk({ open: true, id: p.id, who: nameOf(p) });
    else {
      setSingle(LOGIN_NOTIFY, p.id, nameOf(p));
      close();
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      follow.current = true;
      const next = e.key === 'ArrowDown' ? active + 1 : active < 0 ? 0 : active - 1;
      if (next >= rows.length - 1) more();
      setAt(Math.max(0, Math.min(next, rows.length - 1)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const p = rows[active];
      // 按住不放的不算
      if (p && !e.repeat) choose(p);
    }
  };

  return (
    <>
      <PickSearch
        {...USER_SEARCH}
        onSearch={(t) => {
          setQ(t);
          setPages(1);
          setAt(t.trim() ? 0 : -1);
          list.current?.scrollTo({ top: 0 });
        }}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded
        aria-controls={id}
        aria-activedescendant={rows[active] ? `${id}-${rows[active].id}` : undefined}
      />
      <div
        className="us-poplist ll-scrollbar"
        ref={list}
        // 能滚的元素 Chrome 会让它进 Tab 键的次序；焦点要么在搜索框，要么在钮上
        tabIndex={-1}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 96) more();
        }}
        // 点名单时焦点留在搜索框
        onMouseDown={(e) => e.preventDefault()}
      >
        <div id={id} role="listbox" aria-label={f.label} className="us-lines">
          {rows.map((p, i) => (
            <div
              key={p.id}
              id={`${id}-${p.id}`}
              role="option"
              aria-selected={p.id === single}
              aria-disabled={down || undefined}
              className="us-line us-option"
              data-active={i === active ? '' : undefined}
              onPointerMove={() => setAt(i)}
              onClick={() => choose(p)}
            >
              <PersonInfo p={p} q={q} loaded={loaded} contacted={isContacted(p.user, allowed)} />
              {p.id === single && <IconCheck className="us-check" />}
            </div>
          ))}
        </div>
        <ListStatus
          load={load}
          down={down}
          role={role}
          empty={!rows.length}
          searching={!!q.trim()}
        />
      </div>
      {/* 写在小面板里面：Base UI 把它当作叠在上面的一层，点它、按 Esc 都不带走小面板 */}
      <OwnerConfirm
        ask={ask}
        current={current}
        onClose={() => setAsk((a) => ({ ...a, open: false }))}
        onDone={close}
      />
    </>
  );
}

/** 顶上那一行的高（和 styles/users.css 里的一致）：设着人时，没设人时（一行「未设置」） */
const HEAD_HEIGHT = { set: 60, empty: 40 };
/** 头以外的部分整块的高度（搜索框、八行） */
const BODY_HEIGHT = 460;

/** 上下都放不下时留在原来那一侧、名单在里面滚，不翻到左右 */
const UP_OR_DOWN = { fallbackAxisSide: 'none' } as const;

/** 小面板离设置窗口的边留多少 */
const EDGE = 10;

/**
 * 往下开还是往上开：按设置窗口的上下边算，下面放不下整块、上面更宽裕时往上。Base UI 自己的翻面在这里不起作用：名单跟着
 * 可用高度变矮，它看到的总是放得下
 */
function sideOf(trigger: Element, win: Element, full: number): 'top' | 'bottom' {
  const r = trigger.getBoundingClientRect();
  const w = win.getBoundingClientRect();
  const below = w.bottom - EDGE - r.top;
  return below >= full || below >= r.bottom - (w.top + EDGE) ? 'bottom' : 'top';
}

/** 鼠标离开打开时的位置多远（像素）才算动过：点一下时手会抖一两个像素 */
const MOVED = 6;

/**
 * 打开以后鼠标还没动过：「撤销」正好出现在刚点过的钮的位置，这时它不亮、不接点击（样式见 users.css），不然每次打开都是悬停的
 * 样子，再点一下就撤销了
 */
function useStill() {
  const [still, setStill] = useState(false);
  useEffect(() => {
    if (!still) return;
    let x = 0;
    let y = 0;
    const onMove = (e: PointerEvent) => {
      x += e.movementX;
      y += e.movementY;
      if (Math.hypot(x, y) > MOVED) setStill(false);
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [still]);
  return [still, setStill] as const;
}

/** children 是钮上写的概况 */
export function UserPopover({ f, children }: { f: FieldDef; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState(NO_ASK);
  const s = useSettings();
  const down = useLinkPhase() === 'down';
  // 打开时记下：小面板停在哪个窗口里、往哪边开、有没有设人（头的高开着时不变，撤销以后收起的途中不跳）
  const [place, setPlace] = useState<{ side: 'top' | 'bottom'; win?: Element; empty?: boolean }>({
    side: 'bottom',
  });
  const openedAt = useRef(0);
  const [still, setStill] = useStill();
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  const revoke = (who: string) => {
    if (f.name === OWNER) setAsk({ open: true, id: '', who });
    else {
      setSingle(LOGIN_NOTIFY, '', who);
      close();
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next, { event }) => {
        const win = next ? trigger.current?.closest('.w') : null;
        if (win) {
          openedAt.current = performance.now();
          setStill(!(event instanceof PointerEvent && event.pointerType === 'touch'));
          const empty = !valueOf(s, f.name);
          const full = BODY_HEIGHT + HEAD_HEIGHT[empty ? 'empty' : 'set'];
          setPlace({ side: sideOf(trigger.current!, win, full), win, empty });
        }
        setOpen(next);
      }}
    >
      <PopoverButton ref={trigger} kind="slot" aria-label={f.label} data-user-pick={f.name}>
        {children}
      </PopoverButton>
      <PopoverContent
        className="us-pop"
        aria-label={f.label}
        data-empty={place.empty ? '' : undefined}
        side={place.side}
        collisionBoundary={place.win}
        collisionPadding={EDGE}
        collisionAvoidance={UP_OR_DOWN}
        align="end"
        data-still={still ? '' : undefined}
        initialFocus={() => search.current?.querySelector('input') ?? true}
      >
        <div className="us-popbody" ref={search}>
          <Panel f={f} ask={ask} setAsk={setAsk} close={close} />
        </div>
        {/* 看着在最上面（users.css），排在后面是为了从搜索框按 Tab 走得到「撤销」 */}
        <PickHead
          name={f.name}
          label={f.label}
          disabled={down}
          // 手指没有「动过」可看（见 useStill），刚打开时点「撤销」不算；键盘的 detail 是 0，不受限
          onRevoke={(who, byPointer) => {
            if (byPointer && performance.now() - openedAt.current < 400) return;
            revoke(who);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
