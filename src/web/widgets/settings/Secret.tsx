import { useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Button, ConfirmButton } from '@luoli/ui/controls';
import { PasswordInput, Textarea } from '@luoli/ui/forms';
import { useFocusHeir } from './focus';
import { useLate } from './parts';

/* 一项密钥。只看得到有没有设置，值不回显；替换、清除都写在框里，和别的输入框一样宽。
   草稿：undefined 是没动，字符串是正在填的（空的也算点开了），null 是保存后清除。点开、放弃、撤销以后焦点跟着换到替上来的那一个 */

export type SecretDraft = string | null | undefined;

/** 名称那一行右边的字 */
export const secretNote = (set: boolean, draft: SecretDraft): string =>
  draft === undefined
    ? set
      ? '已设置'
      : '未设置'
    : draft === null || draft.trim()
      ? '未保存'
      : '';

/** 等新的一份画出来，焦点给它 */
const focusLater = (id: string) => window.setTimeout(() => document.getElementById(id)?.focus(), 0);

/** 打开着的输入框。它没了（存好了、放弃了）时焦点交给替上来的那一个 */
function Editing({
  id,
  multiline,
  children,
}: {
  id: string;
  multiline?: boolean;
  children: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  useFocusHeir(el, () => document.getElementById(id));
  return (
    <div ref={el} className="set-secret-edit" data-multiline={multiline ? '' : undefined}>
      {children}
    </div>
  );
}

export function SecretBox({
  id,
  label,
  set,
  draft,
  multiline,
  rows = 3,
  placeholder,
  open,
  disabled,
  busy,
  invalid,
  onDraft,
  onEnter,
}: {
  id: string;
  label: string;
  set: boolean;
  draft: SecretDraft;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  /** 一直是打开的输入框，没有「设置」这一步 */
  open?: boolean;
  disabled?: boolean;
  /** 正在存：钮、输入框都不能动，但留着焦点 */
  busy?: boolean;
  invalid?: boolean;
  onDraft: (draft: SecretDraft) => void;
  onEnter?: () => void;
}) {
  /* 很快就存好的不变灰，灰一下又亮回来像在闪；这时点了也不算 */
  const late = useLate(!!busy);
  const off = { disabled, 'aria-disabled': late || undefined };
  /* 能放弃：点开来填的。一直开着、又没有存着的值时没有可退回的样子 */
  const droppable = !open || set;
  const cancel = () => {
    if (busy) return;
    onDraft(undefined);
    focusLater(id);
  };
  if (draft === null) {
    return (
      <div className="set-secret ll-input" data-size="lg">
        <span className="set-secret-note">保存后清除</span>
        {/* key：不沿用「替换」的节点，它这时正被「再点一次清除」盖着，点不到也拿不住焦点 */}
        <Button key="undo" variant="link" id={id} {...off} onClick={cancel}>
          撤销
        </Button>
      </div>
    );
  }
  if (draft !== undefined || open) {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape' && droppable && draft !== undefined) {
        e.stopPropagation();
        cancel();
      } else if (e.key === 'Enter' && onEnter && !multiline) {
        /* 存好以后焦点会挪到别的钮上，同一下回车不能再按到它 */
        e.preventDefault();
        if (!e.repeat) onEnter();
      }
    };
    const common = {
      id,
      autoFocus: droppable && draft !== undefined,
      'aria-label': label,
      value: draft ?? '',
      disabled,
      readOnly: busy,
      invalid,
      placeholder,
      onKeyDown,
    };
    return (
      <Editing id={id} multiline={multiline}>
        {multiline ? (
          <Textarea
            {...common}
            className="set-code"
            minRows={rows}
            maxRows={8}
            spellCheck={false}
            onChange={(e) => onDraft(e.target.value)}
          />
        ) : (
          <PasswordInput {...common} onValueChange={onDraft} />
        )}
        {droppable && (
          <Button variant="link" className="set-secret-cancel" {...off} onClick={cancel}>
            放弃
          </Button>
        )}
      </Editing>
    );
  }
  return (
    <div className="set-secret ll-input" data-size="lg">
      <span aria-hidden="true">{set ? '••••••••••••' : ''}</span>
      <Button
        variant="link"
        id={id}
        aria-label={`${set ? '替换' : '设置'} ${label}`}
        {...off}
        onClick={() => {
          if (!busy) onDraft('');
        }}
      >
        {set ? '替换' : '设置'}
      </Button>
      {set && (
        <ConfirmButton
          variant="link"
          armedPrefix="再点一次"
          aria-label={`清除 ${label}`}
          {...off}
          onConfirm={() => {
            if (busy) return;
            onDraft(null);
            focusLater(id);
          }}
        >
          清除
        </ConfirmButton>
      )}
    </div>
  );
}
