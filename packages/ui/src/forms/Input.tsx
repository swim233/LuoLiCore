import { Input as BaseInput } from '@base-ui/react/input';
import { useCallback, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, Ref } from 'react';
import { cx } from '../controls/cx';
import { IconEye, IconEyeOff, IconX } from '../icons';
import { setRef } from '../set-ref';
import { useFormConfig } from './config';
import type { FormSize } from './config';

/* 单行输入 Input：Base UI 的 Input（接 Field：校验、出错状态、aria-describedby 都是它给的）加一层「槽」的外壳（.ll-input，样子见 input.css）。
   - leading、trailing：输入框前后的位置，放图标、单位（「秒」）、小按钮；点这两处（不是按钮）也会聚焦输入框；
   - clearable：有字时右边出一个清除按钮（清掉以后焦点回到输入框，走的是真的 input 事件，所以 Field 的校验、脏状态照常）；
   - invalid：强制显示出错的样子（放在 FormField 里时由 Field 自己给，不用写）；
   - value / defaultValue / onValueChange 都认；onValueChange 只给新的字（不要 Base UI 的 details）。
   ref 接到里面的 <input>；className 是外壳的，inputClassName 是 <input> 的。其余属性（type、placeholder、disabled、readOnly、name、required、maxLength……）原样给 <input>。 */
export type InputProps = Omit<
  BaseInput.Props,
  'className' | 'size' | 'prefix' | 'value' | 'defaultValue' | 'onValueChange' | 'ref'
> & {
  size?: FormSize;
  className?: string;
  inputClassName?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  clearable?: boolean;
  clearLabel?: string;
  invalid?: boolean;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  ref?: Ref<HTMLInputElement>;
};

/** 清掉输入框里的字：走原生的 value 写入加 input 事件，React（和 Base UI 的 Field）当成用户清掉的 */
function clearInput(el: HTMLInputElement) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  set?.call(el, '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
}

export function Input({
  size,
  className,
  inputClassName,
  leading,
  trailing,
  clearable,
  clearLabel = '清除',
  invalid,
  value: valueProp,
  defaultValue,
  onValueChange,
  ref,
  disabled,
  readOnly,
  ...rest
}: InputProps) {
  const cfg = useFormConfig({ size });
  const [inner, setInner] = useState(defaultValue ?? '');
  const value = valueProp ?? inner;
  const el = useRef<HTMLInputElement | null>(null);
  const setRefs = useCallback(
    (node: HTMLElement | null) => {
      el.current = node as HTMLInputElement | null;
      setRef(ref, node as HTMLInputElement | null);
    },
    [ref],
  );
  /* 点外壳的空白处（前后的位置、内边距）：焦点给输入框；点在按钮、输入框自己上不管 */
  const focusInput = (e: MouseEvent<HTMLSpanElement>) => {
    const t = e.target as HTMLElement;
    if (t === el.current || t.closest('button')) return;
    e.preventDefault();
    el.current?.focus();
  };
  const canClear = clearable && value !== '' && !disabled && !readOnly;
  return (
    <span
      className={cx('ll-input', className)}
      data-size={cfg.size}
      data-invalid={invalid ? '' : undefined}
      onMouseDown={focusInput}
    >
      {leading != null && <span className="ll-input-aff">{leading}</span>}
      <BaseInput
        ref={setRefs}
        className={cx('ll-input-el', inputClassName)}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        aria-invalid={invalid ? true : undefined}
        onValueChange={(v) => {
          if (valueProp === undefined) setInner(v);
          onValueChange?.(v);
        }}
        {...rest}
      />
      {canClear && (
        <button
          type="button"
          className="ll-input-btn"
          aria-label={clearLabel}
          onClick={() => el.current && clearInput(el.current)}
        >
          <IconX />
        </button>
      )}
      {trailing != null && <span className="ll-input-aff">{trailing}</span>}
    </span>
  );
}

/* 浏览器认不认遮字的样式。画的时候才问：入口加载时不碰 DOM */
const canMask = () => typeof CSS !== 'undefined' && CSS.supports('-webkit-text-security', 'disc');

/* 先调用方自己的处理，blocked 时再挡掉默认动作 */
function blockIf<E extends { preventDefault: () => void }>(blocked: boolean, own?: (e: E) => void) {
  return (e: E) => {
    own?.(e);
    if (blocked) e.preventDefault();
  };
}

export type PasswordInputProps = Omit<InputProps, 'type'> & {
  showLabel?: string;
  hideLabel?: string;
};
/* 密钥、密码输入：Input 加右边的眼睛按钮（切换显示、隐藏）。按钮不抢输入框的焦点（鼠标点它时输入框保持聚焦，光标还在原处）；
   键盘用户 Tab 到它、按空格或回车切换，aria-pressed 说现在是不是显示着。
   按传没传 autoComplete 分两种（type 由它管，不用传）：
   - 没传的是密钥框（API key 之类）：type 一直是 text，藏着时靠样式把字遮成圆点（input.css 的 data-masked），autoComplete="off"。
     不用密码框，是因为浏览器会把存着的登录密码自动填进密码框（写了 off 也照填）、点进去弹出存着的密码、提交后问要不要保存。
     点眼睛也只换遮挡：type 变成过一次 password，Chrome 就一直当它是密码框。
     浏览器不认这个样式时退回密码框（不然字是明着的），眼睛和真的密码框一样换 type。
     遮着时和密码框一样挡掉复制、剪切、拖出，点开以后放行。
     自动首字母大写、自动更正一并关掉：密码框本来没有这两样，普通输入框在屏幕键盘上会有；
   - 传了的（current-password、new-password）是真的密码框，type 在 password 和 text 之间换：这两种要的就是浏览器记住、填上。
   拼写检查默认关掉。其余属性同 Input。 */
export function PasswordInput({
  showLabel = '显示密码',
  hideLabel = '隐藏密码',
  trailing,
  autoComplete,
  onCopy,
  onCut,
  onDragStart,
  ...rest
}: PasswordInputProps) {
  const [shown, setShown] = useState(false);
  const secret = autoComplete === undefined;
  /* 这个框靠样式遮字；不然靠 type="password" */
  const byStyle = secret && canMask();
  const masked = byStyle && !shown;
  return (
    <Input
      spellCheck={false}
      autoCapitalize={secret ? 'off' : undefined}
      autoCorrect={secret ? 'off' : undefined}
      {...rest}
      autoComplete={autoComplete ?? 'off'}
      type={byStyle || shown ? 'text' : 'password'}
      data-masked={masked ? '' : undefined}
      onCopy={blockIf(masked, onCopy)}
      onCut={blockIf(masked, onCut)}
      onDragStart={blockIf(masked, onDragStart)}
      trailing={
        <>
          <button
            type="button"
            className="ll-input-btn"
            aria-label={shown ? hideLabel : showLabel}
            aria-pressed={shown}
            disabled={rest.disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setShown((s) => !s)}
          >
            {shown ? <IconEyeOff /> : <IconEye />}
          </button>
          {trailing}
        </>
      }
    />
  );
}
