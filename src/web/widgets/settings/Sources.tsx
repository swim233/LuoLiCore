import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { Button, Dot, IconButton } from '@luoli/ui/controls';
import { Select } from '@luoli/ui/forms';
import { IconGrip, IconPlus } from '@luoli/ui/icons';
import { SetRow } from '@luoli/ui/layout';
import type { ModelPurpose, ModelSource } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import { useNow } from '../../lib/now';
import { FLASH_MS } from '../../model/settings';
import { openDetail } from '../../model/settings-nav';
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
import { SecBlock } from './parts';
import { usePick } from './pick';
import { StateMark } from './rows';
import type { SectionDef } from './schema';

/* 设置 → 模型 的两节：「来源」（按顺序排，拖动或按 ↑ ↓ 调先后；每个来源一行，名称点了在右栏看详情，右边换当前的模型）
   和「各用途的模型」。数据和操作在 model/sources.ts。 */

interface Drag {
  from: number;
  to: number;
  dy: number;
  /** 被拖的那一行的高 */
  h: number;
  /** 开始拖时各来源的 id：别处改了来源时这次拖动作废 */
  ids: string;
}

const gripId = (id: string) => 'st-grip-' + id;

/** 暂停着的来源。分钟数自己跟着走，切回前台时马上重算 */
function PausedMark({ until }: { until: string }) {
  useNow(1000, { wake: true });
  return (
    <span className="st-mark">
      <Dot tone="warning" />
      暂停使用，约 {pauseMinutes(until, Date.now())} 分钟后重试
    </span>
  );
}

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
  dragging: boolean;
  disabled: boolean;
  onGripDown: (e: ReactPointerEvent) => void;
  onGripKey: (e: KeyboardEvent) => void;
}) {
  const pick = usePick({ t: 'source', id: source.id });
  const { id, name, paused } = source;
  // 名称没存进去时列表上也看得到：右栏可能已经关了、换到别处了
  const unsaved = !!useSourceName(id)?.problem;
  return (
    <div
      className="ms-src"
      data-movable={movable ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      style={offset ? { transform: `translateY(${offset}px)` } : undefined}
    >
      {movable && (
        <IconButton
          id={gripId(id)}
          className="ms-grip"
          size="sm"
          aria-label={`调整「${name}」的顺序`}
          title="拖动或按 ↑ ↓ 调整顺序"
          aria-disabled={disabled || undefined}
          onPointerDown={onGripDown}
          onKeyDown={onGripKey}
        >
          <IconGrip />
        </IconButton>
      )}
      <SetRow
        name={
          <span className="ms-srcname" title={name}>
            {name}
          </span>
        }
        onName={pick.onPick}
        selected={pick.picked}
        data-pick={pick.mark}
        state={
          unsaved || paused || using ? (
            <>
              {unsaved && <StateMark kind="unsaved" />}
              {paused ? (
                <PausedMark until={paused.until} />
              ) : (
                using && (
                  <span className="st-mark">
                    <Dot tone="ok" />
                    使用中
                  </span>
                )
              )}
            </>
          ) : null
        }
      >
        <Select
          className="ms-current st-mono"
          aria-label={`${name}当前使用的模型`}
          value={source.currentModel}
          disabled={disabled}
          options={source.models.map((m) => ({ value: m.id, label: m.id }))}
          onValueChange={(v) => {
            if (!v) return;
            void patchSource(id, { currentModel: v }).then((out) =>
              changedToast(out, 'sources:current:' + id, `已改用 ${v}，自下一次回复起生效`),
            );
          }}
        />
      </SetRow>
    </div>
  );
}

export function SourcesSection({ sec }: { sec: SectionDef }) {
  const state = useModelSources();
  const down = useLinkPhase() === 'down';
  const list = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** 拖着的时候怎么收场（卸载、别处改了来源时用） */
  const cancel = useRef<() => void>(() => {});
  const ids = state?.sources.map((s) => s.id).join() ?? '';
  useEffect(() => () => cancel.current(), []);
  useEffect(() => {
    if (drag && (drag.ids !== ids || down)) cancel.current();
  }, [drag, ids, down]);
  if (!state) return null;
  const all = state.sources;
  const first = usingSource(all);

  const grab = (e: ReactPointerEvent, from: number) => {
    if (e.button !== 0 || down) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).focus();
    const rows = [...list.current!.children].map((el) => el.getBoundingClientRect());
    const y = e.clientY;
    const pointer = e.pointerId;
    let now: Drag = { from, to: from, dy: 0, h: rows[from].height, ids };
    setDrag(now);
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', stop);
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
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      stop();
      move(now.from, now.to);
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointer) stop();
    };
    // Esc 放弃这次拖动，不再传下去（不关右栏、不退全屏）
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
      <div className="ms-srcs" ref={list} data-dragging={drag ? '' : undefined}>
        {all.map((source, i) => (
          <SourceRow
            key={source.id}
            source={source}
            using={source.id === first}
            movable={all.length > 1}
            offset={offset(i)}
            dragging={drag?.from === i}
            disabled={down}
            onGripDown={(e) => grab(e, i)}
            onGripKey={(e) => key(e, i, source.id)}
          />
        ))}
      </div>
      <div className="ms-addrow">
        <Button size="sm" onClick={() => openDetail({ t: 'source-new' })}>
          <IconPlus />
          添加来源
        </Button>
      </div>
    </SecBlock>
  );
}

/** 一个用途：下拉框，旁边是这一行的状态（保存中、已保存加「撤销」，几秒后消失）；没存进去时弹回去，原因写在提示条里 */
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
  useEffect(() => {
    if (!mark) return;
    const t = window.setTimeout(() => setMark(undefined), FLASH_MS);
    return () => window.clearTimeout(t);
  }, [mark]);
  const settle = (out: Changed | undefined) => {
    setBusy(false);
    if (out && !out.ok) changedToast(out, 'sources:purpose:' + purpose);
  };
  return (
    <SetRow
      name={label}
      desc={desc}
      data-key={'purpose-' + purpose}
      state={
        busy ? (
          <StateMark kind="saving" />
        ) : mark?.undo ? (
          <StateMark
            kind="saved"
            onUndo={() => {
              setMark(undefined);
              setBusy(true);
              void mark.undo!().then(settle);
            }}
          />
        ) : null
      }
    >
      <Select
        className="ms-purpose"
        aria-label={label}
        value={choiceValue(state.purposes[purpose])}
        disabled={down}
        options={choiceOptions(state.sources, purpose).map(({ source, model, ...option }) => ({
          ...option,
          label:
            source === undefined ? (
              model
            ) : (
              <span className="ms-choice" title={`${source} · ${model}`}>
                <span className="ms-choice-src">{source}</span>
                <span className="ms-choice-model">· {model}</span>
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
    </SetRow>
  );
}

export function PurposesSection({ sec }: { sec: SectionDef }) {
  const ready = useModelSources() !== undefined;
  if (!ready) return null;
  return (
    <SecBlock title={sec.title} note={sec.note}>
      <div className="set-rows">
        {PURPOSES.map((p) => (
          <PurposeRow key={p.purpose} {...p} />
        ))}
      </div>
    </SecBlock>
  );
}
