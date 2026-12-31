import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { Button, Chevron, Spinner } from '@luoli/ui/controls';
import { IconCheck } from '@luoli/ui/icons';
import { useFocusHeir } from './focus';
import type { PickProps } from './pick';

/* 设置的底子：一节是标题加一张卡片，卡片里是一行行。全设置只有这一种容器，样式在 styles/settings-rows.css。
   一行里名称和说明在左、控件在右；没存进去的原因另占最下面一行，出来时名称和控件不挪 */

/* ---------- 小节 ---------- */

/** 一节。note 写在标题下面；在左右两栏里（after）写在卡片下面，两张卡片的上沿才齐 */
export function SecBlock({
  title,
  note,
  aside,
  after,
  bare,
  className,
  children,
}: {
  title?: string;
  note?: ReactNode;
  /** 标题右边的控件或小字 */
  aside?: ReactNode;
  after?: ReactNode;
  /** 里面自己排，不套卡片 */
  bare?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`set-sec${className ? ' ' + className : ''}`} aria-label={title}>
      {(title || note) && (
        <header className="set-sec-h">
          {title && (
            <div className="set-sec-line">
              <h3>{title}</h3>
              {aside}
            </div>
          )}
          {note && <p>{note}</p>}
        </header>
      )}
      {bare ? children : <div className="set-card ll-face">{children}</div>}
      {after && <p className="set-sec-after">{after}</p>}
    </section>
  );
}

/* ---------- 状态字 ---------- */

/** 一句带圆点的状态：使用中、未安装、暂停使用 */
export function Mark({
  tone,
  spin,
  children,
}: {
  tone?: 'warn' | 'danger' | 'accent' | 'dim';
  spin?: boolean;
  children: ReactNode;
}) {
  return (
    <span className="set-mark" data-tone={tone} data-spin={spin ? '' : undefined}>
      {spin && <Spinner tone="dim" />}
      {children}
    </span>
  );
}

/** 等了多久才写「保存中」（毫秒）：很快就好的不写，字闪一下比不写更乱 */
const LATE_MS = 300;
/** on 连着真了一会儿才是真；变假马上是假 */
export function useLate(on: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return;
    const t = window.setTimeout(() => setLate(true), LATE_MS);
    return () => {
      window.clearTimeout(t);
      setLate(false);
    };
  }, [on]);
  return on && late;
}

/** 等的时候钮上换成 waiting，宽度不变窄。返回写在钮上的几样 */
export function useWaiting(on: boolean, idle: ReactNode, waiting: ReactNode) {
  const late = useLate(on);
  const ref = useRef<HTMLButtonElement>(null);
  const width = useRef(0);
  useLayoutEffect(() => {
    if (!late && ref.current) width.current = ref.current.getBoundingClientRect().width;
  });
  return {
    ref,
    style: late ? { minWidth: width.current } : undefined,
    children: late ? waiting : idle,
  };
}

/** 到时间自己消失的字淡多久（毫秒），和样式里的 set-fade 一样 */
const FADE_MS = 200;
/** now 没了以后，原来是 fades 那一种的再留一会儿，淡掉。返回这时候该画的，和是不是正在淡 */
export function useFading<T extends { kind: string }>(
  now: T | null,
  fades: T['kind'],
): [T | null, boolean] {
  const last = useRef<T | null>(null);
  const [leaving, setLeaving] = useState(false);
  const kind = now?.kind;
  useLayoutEffect(() => {
    const was = last.current;
    last.current = now;
    setLeaving(false);
    if (now || was?.kind !== fades) return;
    last.current = was;
    setLeaving(true);
    const t = window.setTimeout(() => {
      last.current = null;
      setLeaving(false);
    }, FADE_MS);
    return () => window.clearTimeout(t);
  }, [kind]);
  return [now ?? (leaving ? last.current : null), leaving];
}

export type RowStatus = { kind: 'saving' } | { kind: 'saved'; onUndo?: () => void };

function Saved({ onUndo }: { onUndo?: () => void }) {
  const el = useRef<HTMLSpanElement>(null);
  useFocusHeir(el);
  return (
    <span className="set-saved" ref={el}>
      <IconCheck /> 已保存
      {onUndo && (
        <Button variant="link" size="sm" onClick={onUndo}>
          撤销
        </Button>
      )}
    </span>
  );
}

/**
 * 控件左边的「保存中」「✓ 已保存 · 撤销」。浮在外面，出来时别的东西不动；说明长到这里时挪到名称那一行；
 * 「已保存」到时间淡掉。一直是同一个 status 节点，读屏读到的是字变了
 */
export function StatusSlot({ status }: { status: RowStatus | null }) {
  const el = useRef<HTMLSpanElement>(null);
  const [shown, leaving] = useFading(status, 'saved');
  useLayoutEffect(() => {
    const slot = el.current;
    const row = slot?.closest('.set-row-main');
    const desc = row?.querySelector('.set-row-desc');
    if (!slot || !row) return;
    const words = document.createRange();
    if (desc) words.selectNodeContents(desc);
    const end = desc ? words.getBoundingClientRect().right : 0;
    slot.toggleAttribute('data-up', !!shown && end > slot.getBoundingClientRect().left - 8);
  }, [shown?.kind]);
  return (
    <span className="set-status" ref={el} role="status" data-out={leaving ? '' : undefined}>
      {shown?.kind === 'saving' && (
        <>
          <Spinner tone="dim" /> 保存中
        </>
      )}
      {shown?.kind === 'saved' && <Saved onUndo={shown.onUndo} />}
    </span>
  );
}

/** 没存进去的原因，后面跟「重试」「放弃修改」。hush：正在重试，字藏着、地方留着，又没成时原样回来 */
export function ErrText({
  hush,
  onRetry,
  onRevert,
  children,
}: {
  hush?: boolean;
  onRetry?: () => void;
  onRevert?: () => void;
  children: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  useFocusHeir(el);
  return (
    <div className="set-err" ref={el} role="alert" data-hush={hush ? '' : undefined}>
      <span>{children}</span>
      {onRetry && (
        <Button variant="link" size="sm" onClick={onRetry}>
          重试
        </Button>
      )}
      {onRevert && (
        <Button variant="link" size="sm" onClick={onRevert}>
          放弃修改
        </Button>
      )}
    </div>
  );
}

/* ---------- 行 ---------- */

/** 左右两栏里的行：滑杆、数字框占满名称下面一行 */
const Narrow = createContext(false);
export const useNarrow = () => useContext(Narrow);

export interface RowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children'> {
  name: ReactNode;
  /** 名称后面的小标签 */
  tags?: ReactNode;
  desc?: ReactNode;
  /** 名称下面的一句状态（使用中、未保存） */
  mark?: ReactNode;
  /** 名称前面的一格：拖动钮、图标 */
  lead?: ReactNode;
  /** 点得进去的行：整行能点，右边一个小箭头 */
  pick?: PickProps;
  /** 控件左边的状态（StatusSlot） */
  status?: ReactNode;
  /** 最下面一行：没存进去的原因 */
  error?: ReactNode;
  /** 控件占满名称下面一行 */
  stack?: boolean;
  children?: ReactNode;
}

/* 整行能点：名称是一颗钮，它的 ::after 盖满整行；右边的控件叠在上面，各管各的 */
export function Row({
  name,
  tags,
  desc,
  mark,
  lead,
  pick,
  status,
  error,
  stack,
  className,
  children,
  ...rest
}: RowProps) {
  const words = (
    <span className="set-row-word" data-fly={pick && typeof name === 'string' ? 'name' : undefined}>
      {name}
    </span>
  );
  return (
    <div
      className={`set-row${className ? ' ' + className : ''}`}
      data-go={pick ? '' : undefined}
      data-stack={stack ? '' : undefined}
      {...rest}
    >
      <div className="set-row-main">
        {lead !== undefined && <span className="set-row-lead">{lead}</span>}
        <div className="set-row-text">
          <div className="set-row-name">
            {pick ? (
              <button
                type="button"
                className="set-row-go"
                data-pick={pick.mark}
                onClick={pick.onPick}
              >
                {words}
              </button>
            ) : (
              words
            )}
            {tags}
          </div>
          {desc && <div className="set-row-desc">{desc}</div>}
          {mark}
        </div>
        {(children != null || status != null) && (
          <div className="set-row-ctl">
            {status}
            {children}
          </div>
        )}
        {pick && <Chevron className="set-row-chev" />}
      </div>
      {error}
    </div>
  );
}

/** 一整行就是一颗钮：添加来源、退出登录 */
export function ActionRow({
  lead,
  tone,
  children,
  ...rest
}: {
  lead?: ReactNode;
  tone?: 'accent' | 'danger';
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
  'data-pick'?: string;
}) {
  return (
    <button type="button" className="set-row set-act" data-go="" data-tone={tone} {...rest}>
      {lead !== undefined && <span className="set-row-lead">{lead}</span>}
      {children}
    </button>
  );
}

/** 名称在上、控件在下的一项（地址、密钥）：左右两栏的卡片里一项一项往下排，中间不画线 */
export function Field({
  label,
  tags,
  note,
  desc,
  error,
  dataKey,
  children,
}: {
  label: ReactNode;
  tags?: ReactNode;
  /** 名称那一行右边的状态：未保存、已设置 */
  note?: ReactNode;
  desc?: ReactNode;
  error?: ReactNode;
  dataKey?: string;
  children: ReactNode;
}) {
  return (
    <div className="set-field" data-key={dataKey}>
      <div className="set-field-h">
        <span>{label}</span>
        {tags}
        {note && <span className="set-field-note">{note}</span>}
      </div>
      <div className="set-row-ctl">{children}</div>
      {error}
      {desc && <p className="set-field-desc">{desc}</p>}
    </div>
  );
}

/** 第二层的左右两栏；wide 在下面占满 */
export function TwoCols({
  left,
  right,
  wide,
}: {
  left: ReactNode;
  right: ReactNode;
  wide?: ReactNode;
}) {
  return (
    <>
      <div className="set-cols">
        <Narrow value={true}>
          <div className="set-colpart">{left}</div>
          <div className="set-colpart">{right}</div>
        </Narrow>
      </div>
      {wide}
    </>
  );
}
