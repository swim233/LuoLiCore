import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { IconButton } from '@luoli/ui/controls';
import { Select } from '@luoli/ui/forms';
import { IconGrip, IconPlus } from '@luoli/ui/icons';
import { motionOn } from '@luoli/ui/motion';
import type { ModelPurpose, ModelSource } from '../../../server/types';
import { useNow } from '../../lib/now';
import { useLinkPhase } from '../../model/link';
import { FLASH_MS } from '../../model/settings';
import {
  choosePurpose,
  moveSource,
  patchSource,
  useModelSources,
  useSourceName,
} from '../../model/sources';
import type { Changed } from '../../model/sources';
import {
  PURPOSES,
  choiceOf,
  choiceOptions,
  choiceValue,
  dragAt,
  pauseMinutes,
  usingSource,
} from '../../model/sources-rules';
import { changedToast } from './changed-toast';
import { ActionRow, Mark, Row, SecBlock, StatusSlot, useLate } from './parts';
import { pickOf } from './pick';
import type { SectionDef } from './schema';
import { useGlide } from './sort-glide';

/* 「模型」的两节：「模型列表」（来源按顺序排，拖动或按 ↑ ↓ 调先后；一个来源一行，点进去看详情，右边换当前的模型）
   和「模型路由」（各用途用哪个模型）。数据和操作在 model/sources.ts。 */

/* ---------- 来源的状态 ---------- */

/** 暂停着的来源。分钟数自己跟着走，切回前台时马上重算 */
function PausedMark({ until }: { until: string }) {
  useNow(1000, { wake: true });
  return <Mark tone="warn">暂停使用，约 {pauseMinutes(until, Date.now())} 分钟后重试</Mark>;
}

/** 名称下面、详情标题旁的一句：正在用、暂停着 */
export function SourceMark({ source, using }: { source: ModelSource; using: boolean }) {
  if (source.paused) return <PausedMark until={source.paused.until} />;
  return using ? <Mark>使用中</Mark> : null;
}

/* ---------- 模型列表 ---------- */

interface Drag {
  from: number;
  to: number;
  dy: number;
  /** 被拖的那一行的高 */
  h: number;
  /** 开始拖时各来源的 id：别处改了来源时这次拖动作废 */
  ids: string;
  /** 松手了，正滑进空出来的位置 */
  dropping?: boolean;
}

/** 松手以后滑到位（毫秒），和样式里 .set-src[data-dragging='dropping'] 的一样 */
const DROP_MS = 240;

const gripId = (id: string) => 'st-grip-' + id;

const move = (from: number, to: number) =>
  void moveSource(from, to).then((out) => changedToast(out, 'sources:order', '已调整顺序'));

function SourceRow({
  source,
  using,
  movable,
  offset,
  dragging,
  disabled,
  onGripDown,
  onGripKey,
}: {
  source: ModelSource;
  using: boolean;
  movable: boolean;
  offset: number;
  dragging: 'held' | 'dropping' | undefined;
  disabled: boolean;
  onGripDown: (e: ReactPointerEvent) => void;
  onGripKey: (e: KeyboardEvent) => void;
}) {
  const { id, name } = source;
  // 名称没存进去时列表上也看得到：详情可能已经退出去了
  const unsaved = !!useSourceName(id)?.problem;
  return (
    <div
      className="set-src"
      data-id={id}
      data-dragging={dragging}
      style={offset ? { top: offset } : undefined}
    >
      <Row
        name={name}
        pick={pickOf({ t: 'source', id })}
        mark={
          unsaved ? <Mark tone="danger">未保存</Mark> : <SourceMark source={source} using={using} />
        }
        lead={
          movable && (
            <IconButton
              id={gripId(id)}
              className="set-grip"
              size="sm"
              aria-label={`调整「${name}」的顺序`}
              title="拖动或按 ↑ ↓ 调整顺序"
              aria-disabled={disabled || undefined}
              onPointerDown={onGripDown}
              onKeyDown={onGripKey}
            >
              <IconGrip />
            </IconButton>
          )
        }
      >
        <Select
          aria-label={`${name}当前使用的模型`}
          value={source.currentModel}
          disabled={disabled}
          options={source.models.map((m) => ({ value: m.id, label: m.id }))}
          onValueChange={(v) => {
            if (!v || v === source.currentModel) return;
            void patchSource(id, { currentModel: v }).then((out) =>
              changedToast(out, 'sources:current:' + id, `已改用 ${v}，自下一次回复起生效`),
            );
          }}
        />
      </Row>
    </div>
  );
}

export function SourcesSection({ sec }: { sec: SectionDef }) {
  const state = useModelSources();
  const down = useLinkPhase() === 'down';
  const [drag, setDrag] = useState<Drag | null>(null);
  /** 拖着的时候怎么收场（卸载、别处改了来源时用） */
  const cancel = useRef<() => void>(() => {});
  const ids = state?.sources.map((s) => s.id).join() ?? '';
  const { list, skip } = useGlide(ids);
  useEffect(() => () => cancel.current(), []);
  useEffect(() => {
    if (drag && (drag.ids !== ids || down)) cancel.current();
  }, [drag, ids, down]);
  if (!state) return null;
  const all = state.sources;
  const first = usingSource(all);

  const grab = (e: ReactPointerEvent, from: number) => {
    if (e.button !== 0 || down || drag) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).focus();
    const rows = [...list.current!.querySelectorAll(':scope > .set-src')].map((el) =>
      el.getBoundingClientRect(),
    );
    const y = e.clientY;
    const pointer = e.pointerId;
    let now: Drag = { from, to: from, dy: 0, h: rows[from].height, ids };
    let timer = 0;
    setDrag(now);
    const unhook = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', stop);
    };
    const stop = () => {
      window.clearTimeout(timer);
      unhook();
      cancel.current = () => {};
      setDrag(null);
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      // 松开的那一下没收到（松在了别的窗口上）
      if (ev.buttons === 0) return stop();
      now = { ...now, ...dragAt(rows, from, ev.clientY - y) };
      setDrag(now);
    };
    /* 先滑进空出来的位置，到了再真的换：换的那一刻各行已经在原处，看不出来 */
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      unhook();
      const { to } = now;
      const land =
        to > from ? rows[to].bottom - now.h - rows[from].top : rows[to].top - rows[from].top;
      now = { ...now, dy: land, dropping: true };
      setDrag(now);
      timer = window.setTimeout(
        () => {
          cancel.current = () => {};
          setDrag(null);
          if (to === from) return;
          skip.current = true;
          move(from, to);
        },
        motionOn() ? DROP_MS : 0,
      );
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointer) stop();
    };
    // Esc 放弃这次拖动，不再传下去（不退一层、不关窗口）
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      stop();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', stop);
    cancel.current = stop;
  };

  const key = (e: KeyboardEvent, index: number, id: string) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    if (down) return;
    move(index, index + (e.key === 'ArrowUp' ? -1 : 1));
    // 那一行在页面里挪了位置，焦点带回它的把手
    requestAnimationFrame(() => document.getElementById(gripId(id))?.focus());
  };

  const offset = (i: number) => {
    if (!drag || drag.ids !== ids) return 0;
    if (i === drag.from) return drag.dy;
    if (drag.from < i && i <= drag.to) return -drag.h;
    if (drag.to <= i && i < drag.from) return drag.h;
    return 0;
  };

  return (
    <SecBlock title={sec.title} note={sec.note}>
      <div className="set-srcs" ref={list} data-dragging={drag ? '' : undefined}>
        {all.map((source, i) => (
          <SourceRow
            key={source.id}
            source={source}
            using={source.id === first}
            movable={all.length > 1}
            offset={offset(i)}
            dragging={drag?.from === i ? (drag.dropping ? 'dropping' : 'held') : undefined}
            disabled={down}
            onGripDown={(e) => grab(e, i)}
            onGripKey={(e) => key(e, i, source.id)}
          />
        ))}
      </div>
      <ActionRow
        tone="accent"
        lead={<IconPlus />}
        data-pick={pickOf({ t: 'source-new' }).mark}
        onClick={pickOf({ t: 'source-new' }).onPick}
      >
        添加来源
      </ActionRow>
    </SecBlock>
  );
}

/* ---------- 模型路由 ---------- */

/** 一个用途：下拉框，左边是这一行的状态（保存中、已保存加「撤销」，几秒后消失）；没存进去时弹回去，原因写在提示条里 */
function PurposeRow({
  purpose,
  label,
  desc,
}: {
  purpose: ModelPurpose;
  label: string;
  desc?: string;
}) {
  const state = useModelSources()!;
  const down = useLinkPhase() === 'down';
  const [mark, setMark] = useState<Changed & { ok: true }>();
  const [busy, setBusy] = useState(false);
  const saving = useLate(busy);
  useEffect(() => {
    if (!mark) return;
    const t = window.setTimeout(() => setMark(undefined), FLASH_MS);
    return () => window.clearTimeout(t);
  }, [mark]);
  const settle = (out: Changed | undefined) => {
    setBusy(false);
    if (out && !out.ok) changedToast(out, 'sources:purpose:' + purpose);
  };
  const back = mark?.undo;
  return (
    <Row
      name={label}
      desc={desc}
      data-key={'purpose-' + purpose}
      status={
        <StatusSlot
          status={
            saving
              ? { kind: 'saving' }
              : back
                ? {
                    kind: 'saved',
                    onUndo: () => {
                      setMark(undefined);
                      setBusy(true);
                      void back().then(settle);
                    },
                  }
                : null
          }
        />
      }
    >
      <Select
        aria-label={label}
        value={choiceValue(state.purposes[purpose])}
        disabled={down}
        options={choiceOptions(state.sources, purpose).map(({ source, model, ...option }) => ({
          ...option,
          label:
            source === undefined ? (
              model
            ) : (
              <span className="set-choice" title={`${source} · ${model}`}>
                <span>{source}</span>
                <span>· {model}</span>
              </span>
            ),
        }))}
        onValueChange={(v) => {
          if (!v) return;
          setMark(undefined);
          setBusy(true);
          void choosePurpose(purpose, choiceOf(v)).then((out) => {
            settle(out);
            if (out?.ok) setMark(out);
          });
        }}
      />
    </Row>
  );
}

export function PurposesSection({ sec }: { sec: SectionDef }) {
  const ready = useModelSources() !== undefined;
  if (!ready) return null;
  return (
    <SecBlock title={sec.title} note={sec.note}>
      {PURPOSES.map((p) => (
        <PurposeRow key={p.purpose} {...p} />
      ))}
    </SecBlock>
  );
}
