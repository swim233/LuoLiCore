import { useCallback, useLayoutEffect, useRef } from 'react';
import type { HTMLAttributes, ReactNode, Ref, TextareaHTMLAttributes } from 'react';
import { cx } from '../controls/cx';
import { autosize } from './autosize';

export interface ComposerProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'rows' | 'className' | 'children'
> {
  /** 下面一行左边的提示（11、最淡） */
  hint?: ReactNode;
  /** 下面一行右边的钮：发送是 <Button variant="primary">，回复中换成 <Button variant="danger">中止</Button>；库只管样子 */
  action?: ReactNode;
  /** 附件（已经贴进来的图）：放在框和下面那一行之间；不写就没有这一块 */
  attachments?: ReactNode;
  /** 框里的字最高多少像素（再多就停在上限、里面滚）；默认 140 */
  maxHeight?: number;
  /** 框最矮多少像素（默认一行高）。用的地方想让框暂时不缩时给（比如发出消息后，等新消息进了时间线再缩）；内容比它高时还是跟着内容 */
  minHeight?: number;
  /** 外层的类名 */
  className?: string;
  ref?: Ref<HTMLTextAreaElement>;
}

/* 输入区：对话里发消息的地方。一块凹下去的面（圆角 16、最小高 72），里面从上到下是：多行的框、附件、下面一行（左边提示、右边一个钮）。
   - 框随内容长高：最少一行，最多 maxHeight（默认 140）；超过上限才出滚动条、里面滚（量高度、夹上下限的算法同 Textarea，forms/autosize.ts）；
   - 聚焦（框里有焦点）：细线变强调色、外面一圈 2 像素的淡光；disabled 时不能打字（回复中：钮换成「中止」，由用的地方传）；
   - 库只管样子和框的长高：发送、粘贴、拖入、Enter 的处理都由用的地方接（onKeyDown、onPaste、onDrop 写在这里，原样给 <textarea>，外层多余的属性给外层）。
   样式见 forms/composer.css */
export function Composer({
  hint,
  action,
  attachments,
  maxHeight = 140,
  minHeight,
  className,
  ref,
  value,
  onInput,
  disabled,
  ...rest
}: ComposerProps) {
  const el = useRef<HTMLTextAreaElement | null>(null);
  const setRefs = useCallback(
    (node: HTMLTextAreaElement | null) => {
      el.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  const fit = useCallback(() => {
    const t = el.current;
    if (!t) return;
    const cs = getComputedStyle(t);
    const fontSize = parseFloat(cs.fontSize) || 13;
    const lineHeight = parseFloat(cs.lineHeight) || fontSize * 1.55;
    t.style.height = 'auto';
    const { height, overflow } = autosize({
      scrollHeight: t.scrollHeight,
      lineHeight,
      padding: 0,
      minRows: 1,
      maxRows: maxHeight / lineHeight,
    });
    t.style.height = `${Math.max(height, minHeight ?? 0)}px`;
    t.style.overflowY = overflow ? 'auto' : 'hidden';
  }, [maxHeight, minHeight]);
  useLayoutEffect(fit, [fit, value]);
  /* 宽度变了折行跟着变：只在宽度真的变了时重新量 */
  useLayoutEffect(() => {
    const t = el.current;
    if (!t || typeof ResizeObserver === 'undefined') return;
    let w = t.clientWidth;
    const ro = new ResizeObserver(() => {
      if (t.clientWidth !== w) {
        w = t.clientWidth;
        fit();
      }
    });
    ro.observe(t);
    return () => ro.disconnect();
  }, [fit]);
  return (
    <div className={cx('ll-composer', className)} data-disabled={disabled ? '' : undefined}>
      <textarea
        ref={setRefs}
        className="ll-composer-el ll-scrollbar"
        rows={1}
        value={value}
        disabled={disabled}
        onInput={(e) => {
          fit();
          onInput?.(e);
        }}
        {...rest}
      />
      {attachments != null && <div className="ll-composer-atts">{attachments}</div>}
      {(hint != null || action != null) && (
        <div className="ll-composer-foot">
          <span className="ll-composer-hint">{hint}</span>
          {action}
        </div>
      )}
    </div>
  );
}

export interface MiniInputProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** 一句字（最淡、一行、放不下省略）；也可以放一个 <input className="ll-mini-input-el">，样子同 */
  children?: ReactNode;
  /** 右边的主要钮（22 高：<Button size="sm" variant="primary">） */
  action?: ReactNode;
}

/* 紧凑的一行：药丸、高 36，卡片里的输入入口；右边一个 22 高的主要钮。样式见 forms/composer.css */
export function MiniInput({ action, className, children, ...rest }: MiniInputProps) {
  return (
    <div className={cx('ll-mini-input', className)} {...rest}>
      <span className="ll-mini-input-text">{children}</span>
      {action}
    </div>
  );
}
