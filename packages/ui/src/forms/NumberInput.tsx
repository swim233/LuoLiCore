import { NumberField } from '@base-ui/react/number-field';
import { useCallback, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { cx } from '../controls/cx';
import { IconGrip, IconMinus, IconPlus } from '../icons';
import { useFormConfig } from './config';
import type { FormSize } from './config';
import { displayText, freshTrack, inputSeen, textOnEnter, valueSeen } from './number-enter';
import { numberFormat } from './value-text';

/* 数字输入 NumberInput：Base UI 的 NumberField（键盘 ↑ ↓、Shift 一次加大步、Alt 小步、Home/End 到最小最大、
   输入时按 min、max 夹住、接 Field 的校验）加槽的外壳。两头各一个加减钮（减在左、加在右，数字居中）。
   - min、max、step（默认 1）、smallStep、largeStep、format（Intl.NumberFormat 的选项，默认不加千分位：useGrouping: false，要的话自己写 useGrouping: true）、locale；
   - unit：数字后面的单位（「秒」）；
   - 拖动改值（scrub）默认关：scrub 打开后，单位（没有单位时一个把手）成了拖动区，按住左右拖就改值，鼠标指针换成两个箭头；
   - 滚轮改值（wheel）默认关（页面一滚、数字就改了，容易误改）：wheel 打开后，输入框聚焦时滚轮才改。
   value 是 number 或 null（空）；onValueChange 只给新的值。其余属性（disabled、readOnly、required、name、placeholder……）见 Base UI。
   回车：Base UI 打字时不改框里的字、到失焦才整理（输入 999、上限 200，值已经是 200，框里还是 999），所以回车时库把框里的字立刻换成失焦时会整理成的样子（200），
   焦点不动；打字中途的字、空着、解析不出数字时不动（算法见 number-enter.ts）。**回车只换字、不动值**：换上去的字解析回来不是原来那个数的（格式显示的位数比值低：
   默认格式最多显示 3 位小数、百分比默认 0 位、货币默认 2 位，打 1.23456 时）就不换，回车什么都不做，留给失焦时 Base UI 自己处理，
   所以「打字、回车、失焦」和「打字、直接失焦」最后框里的字、用的人手里的值、最后报的值（不受控时表单里的值）都一样。
   次数有一个例外：打了超出范围的数（999，上限 200）时，直接失焦会让 Base UI 把打字时已经报过的 200 再报一次（拿框里的 999 又夹成 200）；
   回车把框里的字换成 200 以后失焦没有这一次。所以回车那条路只会比直接失焦少报一次重复的同一个数，不会多报、不会报出不同的数。直接失焦那条路是 Base UI 自己的做法，库不改。
   换字走的是原生的 value 写入加 input 事件（和 Input 的清除钮一样）；换字引起的 onValueChange 只有「还是原来那个数」时才不报给用的人（值早就报过了）。
   事先算不准的格式（紧凑写法 1.2K 这类 Base UI 解析不回来的）：换字以后 Base UI 报回来的不是同一个数（或者没报），就把字换回原来的，
   Base UI 里面的值因此回到原来的（同一段字解析出同一个数），这中间的值不报给用的人。 */
export interface NumberInputProps {
  size?: FormSize;
  className?: string;
  value?: number | null;
  defaultValue?: number;
  onValueChange?: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  smallStep?: number;
  largeStep?: number;
  format?: Intl.NumberFormatOptions;
  locale?: Intl.LocalesArgument;
  unit?: ReactNode;
  scrub?: boolean;
  wheel?: boolean;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  'aria-label'?: string;
  incrementLabel?: string;
  decrementLabel?: string;
}

/** 把框里的字换成 text：走原生的 value 写入加 input 事件，React 和 Base UI 当成用户改的（焦点不动） */
function setInputText(el: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function NumberInput({
  size,
  className,
  value,
  defaultValue,
  onValueChange,
  min,
  max,
  step,
  smallStep,
  largeStep,
  format,
  locale,
  unit,
  scrub,
  wheel,
  placeholder,
  invalid,
  disabled,
  readOnly,
  required,
  name,
  id,
  'aria-label': ariaLabel,
  incrementLabel = '增加',
  decrementLabel = '减少',
}: NumberInputProps) {
  const cfg = useFormConfig({ size });
  const fmt = useMemo(() => numberFormat(format), [format]);
  const track = useRef(freshTrack());
  /* 回车换字期间 Base UI 报的值先攒在这里（不直接报给用的人），换完核对了再决定 */
  const held = useRef<((v: number | null) => void) | null>(null);
  /* 输入事件的计数要比 Base UI 的解析先到：挂在框自己身上的原生监听，比 React 在根上的监听早 */
  const watchInput = useCallback((el: HTMLInputElement | null) => {
    if (!el) return;
    const seen = () => {
      track.current = inputSeen(track.current);
    };
    el.addEventListener('input', seen);
    return () => el.removeEventListener('input', seen);
  }, []);
  return (
    <NumberField.Root
      className={cx('ll-num', className)}
      data-size={cfg.size}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(v) => {
        track.current = valueSeen(track.current, v);
        if (held.current) held.current(v);
        else onValueChange?.(v);
      }}
      min={min}
      max={max}
      step={step}
      smallStep={smallStep}
      largeStep={largeStep}
      format={fmt}
      locale={locale}
      allowWheelScrub={wheel ?? false}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      name={name}
      id={id}
    >
      <NumberField.Group
        className="ll-input"
        data-invalid={invalid ? '' : undefined}
        data-size={cfg.size}
      >
        <NumberField.Decrement className="ll-num-btn" aria-label={decrementLabel}>
          <IconMinus />
        </NumberField.Decrement>
        <NumberField.Input
          ref={watchInput}
          className="ll-input-el"
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-invalid={invalid ? true : undefined}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            const el = e.currentTarget;
            const typed = el.value;
            const text = textOnEnter(track.current, typed, (n) => displayText(n, locale, fmt));
            if (text === null) return;
            /* 回车前用的人手里的值：就是打这段字时 Base UI 报出来的 */
            const before = track.current.value;
            const seen: { v?: number | null } = {};
            held.current = (v) => {
              seen.v = v;
            };
            try {
              const [start, end] = [el.selectionStart, el.selectionEnd];
              setInputText(el, text);
              /* 换上去的字解析回来不是原来那个数（或者解析不出来、没报值）：换回原来的字，光标也放回去 */
              if (!('v' in seen) || !Object.is(seen.v, before)) {
                setInputText(el, typed);
                el.setSelectionRange(start, end);
              }
            } finally {
              held.current = null;
            }
            /* 到这里 Base UI 里面的值应该已经是原来那个数（同一段字解析出同一个数）；不是的话把它报给用的人，让两边一致 */
            if ('v' in seen && !Object.is(seen.v, before)) onValueChange?.(seen.v ?? null);
          }}
        />
        {scrub ? (
          <NumberField.ScrubArea className="ll-input-aff ll-num-scrub">
            {unit ?? <IconGrip />}
            <NumberField.ScrubAreaCursor className="ll-num-cursor">
              <IconGrip />
            </NumberField.ScrubAreaCursor>
          </NumberField.ScrubArea>
        ) : (
          unit != null && <span className="ll-input-aff">{unit}</span>
        )}
        <NumberField.Increment className="ll-num-btn" aria-label={incrementLabel}>
          <IconPlus />
        </NumberField.Increment>
      </NumberField.Group>
    </NumberField.Root>
  );
}
