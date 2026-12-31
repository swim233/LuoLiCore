import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Chevron } from '@luoli/ui/controls';
import { SOFT } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { useStore } from '@luoli/ui/store';
import { SLOW } from '../../lib/debug';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { clockText, levelName, summaryOf } from '../../model/log-rules';
import type { LogEntry } from '../../model/log-rules';
import { toggleLogGroup } from '../../model/logs';
import { closeDetail, settingsNav, toggleDetail } from '../../model/settings-nav';
import { LogDetail } from './LogDetail';

/* 日志的一行：时间、级别、事件、会话、内容几列，点开在下面原地展开详情；连着的相同警告和错误并成一行，点开是里面的各条 */

const convName = (id: string) => {
  const c = db.conv(id);
  return c ? convNameOf(c.title, c.kind) : id;
};

const toneOf = (level: number) => (level >= 50 ? 'danger' : level >= 40 ? 'warn' : undefined);

function Cells({
  e,
  extra,
}: {
  e: LogEntry;
  /** 合并行的次数和结束时间，排在错误原因前面 */
  extra?: ReactNode;
}) {
  if (!e.fields) return <span className="log-raw">{e.line}</span>;
  return (
    <>
      <span className="log-time">{e.time === undefined ? '' : clockText(e.time)}</span>
      <span className="log-level">{e.level >= 40 && <i>{levelName(e.level)}</i>}</span>
      <span className="log-event">{e.event}</span>
      <span className="log-conv">{e.conversationId ? convName(e.conversationId) : ''}</span>
      <span className="log-text">
        {extra}
        {e.reason && <em>{e.reason}</em>}
        {summaryOf(e).map((x, i) => (
          <span key={i}>{x}</span>
        ))}
      </span>
    </>
  );
}

/** 一行下面展开的东西：看着它长开、收起，半路反过来从眼下的高度接着走。收好以后才拿掉；长列表把这一行重新画出来时直接是开着的样子 */
function Grow({
  open,
  row,
  id,
  label,
  children,
}: {
  open: boolean;
  /** 收起时焦点在里面，就还给这一行 */
  row: RefObject<HTMLElement | null>;
  id: string;
  label?: string;
  children: () => ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(!open);
  const was = useRef(open);
  const running = useRef<Animation | null>(null);
  if (open && gone) setGone(false);
  useLayoutEffect(() => {
    const node = el.current;
    if (was.current === open || !node) return;
    was.current = open;
    if (!open && node.contains(document.activeElement)) row.current?.focus({ preventScroll: true });
    if (!motionOn()) {
      if (!open) setGone(true);
      return;
    }
    const midway = running.current !== null;
    const now = node.getBoundingClientRect().height;
    running.current?.cancel();
    const from = midway || !open ? now : 0;
    const to = open ? node.getBoundingClientRect().height : 0;
    /* 收起的停在 0 上，等这一块拿掉 */
    const a = node.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: SOFT.ms * SLOW,
      easing: SOFT.css,
      fill: open ? 'none' : 'forwards',
    });
    running.current = a;
    a.onfinish = () => {
      running.current = null;
      if (!open) setGone(true);
    };
  }, [open]);
  if (gone && !open) return null;
  return (
    <div ref={el} id={id} className="log-grow" role="region" aria-label={label} inert={!open}>
      {children()}
    </div>
  );
}

export function LineRow({ e }: { e: LogEntry }) {
  const open = useStore(settingsNav, (s) => s.sel?.t === 'log' && s.sel.at === e.at);
  const row = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <div className="log-item" data-open={open ? '' : undefined} data-tone={toneOf(e.level)}>
      <button
        ref={row}
        type="button"
        className="log-row"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => toggleDetail({ t: 'log', at: e.at })}
      >
        <Cells e={e} />
      </button>
      <Grow open={open} row={row} id={id} label={e.fields ? e.event : '原文'}>
        {() => <LogDetail e={e} row={row} />}
      </Grow>
    </div>
  );
}

export function GroupRow({
  entries,
  open,
  nested,
  onSpread,
}: {
  entries: LogEntry[];
  open: boolean;
  /** 展开的几条放在这一条里；不是的由列表排在它后面 */
  nested: boolean;
  /** 展开、收起是列表里多几条、少几条 */
  onSpread: () => void;
}) {
  const row = useRef<HTMLButtonElement>(null);
  const id = useId();
  const first = entries[0]!;
  const last = entries.at(-1)!;
  const toggle = () => {
    const { sel } = settingsNav.get();
    if (open && sel?.t === 'log' && entries.some((e) => e.at === sel.at)) closeDetail();
    if (!nested) onSpread();
    toggleLogGroup(entries, open);
  };
  return (
    <div className="log-item" data-tone={toneOf(first.level)} data-group="">
      <button
        ref={row}
        type="button"
        className="log-row"
        aria-expanded={open}
        aria-controls={open && nested ? id : undefined}
        onClick={toggle}
      >
        <Cells
          e={first}
          extra={
            <b>
              ×{entries.length}
              {last.time === undefined ? '' : ` 至 ${clockText(last.time)}`}
            </b>
          }
        />
        <Chevron />
      </button>
      {nested && (
        <Grow open={open} row={row} id={id} label={first.event}>
          {() => entries.map((e) => <LineRow key={e.at} e={e} />)}
        </Grow>
      )}
    </div>
  );
}
