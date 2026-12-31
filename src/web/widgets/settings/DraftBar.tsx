import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Button, Dot, Spinner } from '@luoli/ui/controls';
import { useLinkPhase } from '../../model/link';
import { ErrText, Mark, useLate, useWaiting } from './parts';
import { SaveBar } from './Stage';

/* 点「保存」才生效的几处（来源的接口、凭据、语义检索）共用的：底下的保存条，卡片里的测试 */

export const Unsaved = () => <Mark tone="accent">未保存</Mark>;

/** 保存条：没存进去的原因，放弃、保存。label 是保存钮上的字，不写是「保存 n 项修改」 */
export function DraftBar({
  n,
  busy,
  problem,
  label,
  onDrop,
  onSave,
}: {
  n: number;
  busy: boolean;
  problem?: ReactNode;
  label?: string;
  onDrop: () => void;
  onSave: () => void;
}) {
  const down = useLinkPhase() === 'down';
  /* 保存期间数目定住：改动的通知比回应先到，存好的几项这时已经不算修改了 */
  const held = useRef(n);
  if (n && !busy) held.current = n;
  const on = busy ? held.current > 0 : n > 0;
  const saving = busy && on;
  const late = useLate(saving);
  const now = useWaiting(saving, label ?? `保存 ${held.current} 项修改`, '保存中…');
  /* 存好以后条往下收的那一会儿，钮留着刚才的样子 */
  const last = useRef(now);
  if (on) last.current = now;
  const save = last.current;
  return (
    <SaveBar on={on}>
      {problem && <ErrText>{problem}</ErrText>}
      <span className="set-save-sp" />
      <Button
        aria-disabled={late || undefined}
        onClick={() => {
          if (!busy) onDrop();
        }}
      >
        放弃
      </Button>
      <Button
        {...save}
        variant="primary"
        aria-disabled={late || down || undefined}
        title="Ctrl+S"
        onClick={onSave}
      />
    </SaveBar>
  );
}

/** 没测过时「测试连接」旁边的一句 */
export const tryNote = (drafted: boolean): string =>
  drafted ? '以当前填写的值请求一次，不保存。' : '请求一次，确认接口、key 与模型可用。';

/** 「测试」和它的结果。children 是没测过的提示，或者测完的一句；正在请求的由这里写 */
export function ProbeLine({
  label,
  phase,
  saving,
  disabled,
  onClick,
  children,
}: {
  label: string;
  phase: 'idle' | 'busy' | 'ok' | 'fail' | 'invalid';
  /** 正在保存：先不能测 */
  saving?: boolean;
  /** 还没有东西可测 */
  disabled?: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  const down = useLinkPhase() === 'down';
  const late = useLate(!!saving);
  return (
    <div className="set-probe">
      <Button
        aria-disabled={phase === 'busy' || late || down || disabled || undefined}
        onClick={onClick}
      >
        {label}
      </Button>
      <span className="set-probe-note" data-phase={phase} role="status">
        {phase === 'busy' ? (
          <>
            <Spinner tone="accent" /> 正在请求…
          </>
        ) : (
          <>
            {phase === 'ok' && <Dot tone="ok" />}
            {children}
          </>
        )}
      </span>
    </div>
  );
}
