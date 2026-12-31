import { useCallback, useLayoutEffect, useRef } from 'react';
import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  ReactNode,
  Ref,
  TextareaHTMLAttributes,
} from 'react';
import { cx } from '../controls/cx';
import { setRef } from '../set-ref';
import { autosize } from './autosize';
import { useFitOnWidth } from './use-fit-on-width';

export interface ComposerProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'rows' | 'className' | 'children'
> {
  /** 框下面居中的一行小字，不占输入区的高度（画在它下沿外面，用的地方要留出 22） */
  hint?: ReactNode;
  /** 左边的钮：添加图片（<IconButton size="lg">） */
  leading?: ReactNode;
  /** 右边的钮：<ComposerSend> */
  action?: ReactNode;
  /** 附件（已经贴进来的图）：排在框的上面；不写就没有这一块 */
  attachments?: ReactNode;
  /** 框里的字最高多少像素（再多就停在上限、里面滚）；默认六行，144 */
  maxHeight?: number;
  /** 框最矮多少像素（默认一行高）。用的地方想让框暂时不缩时给（比如发出消息后，等新消息进了时间线再缩）；内容比它高时还是跟着内容 */
  minHeight?: number;
  /** 外层的类名 */
  className?: string;
  ref?: Ref<HTMLTextAreaElement>;
}

/* 输入区：对话里发消息的地方。一条药丸，一行里从左到右是：左边的钮、多行的框、右边的钮；附件排在这一行上面。
   - 框随内容长高：最少一行，最多 maxHeight；超过上限才出滚动条、里面滚（量高度、夹上下限的算法同 Textarea，forms/autosize.ts）；
   - 聚焦（框里有焦点）时细边亮起来；disabled 时不能打字；
   - 库只管样子和框的长高：发送、粘贴、拖入、Enter 的处理都由用的地方接（onKeyDown、onPaste、onDrop 写在这里，原样给 <textarea>）。
   样式见 forms/composer.css */
export function Composer({
  hint,
  action,
  attachments,
  leading,
  maxHeight = 144,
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
      setRef(ref, node);
    },
    [ref],
  );
  const fit = useCallback(() => {
    const t = el.current;
    if (!t) return;
    const cs = getComputedStyle(t);
    const fontSize = parseFloat(cs.fontSize) || 13;
    const lineHeight = parseFloat(cs.lineHeight) || fontSize * 1.6;
    const padding = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    t.style.height = 'auto';
    const { height, overflow } = autosize({
      scrollHeight: t.scrollHeight,
      lineHeight,
      padding,
      minRows: 1,
      maxRows: maxHeight / lineHeight,
    });
    t.style.height = `${Math.max(height, minHeight ?? 0)}px`;
    t.style.overflowY = overflow ? 'auto' : 'hidden';
  }, [maxHeight, minHeight]);
  useLayoutEffect(fit, [fit, value]);
  useFitOnWidth(el, fit);
  return (
    <div className={cx('ll-composer', className)} data-disabled={disabled ? '' : undefined}>
      {attachments != null && <div className="ll-composer-atts">{attachments}</div>}
      <div className="ll-composer-row">
        {leading}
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
        {action}
      </div>
      {hint != null && <span className="ll-composer-hint">{hint}</span>}
    </div>
  );
}

export interface ComposerSendProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'children'
> {
  /** ready：有东西可发，蓝底白箭头；stop：正在回复，点了中止，灰底方块；不写是还没有东西可发，只有一个灰箭头 */
  state?: 'ready' | 'stop';
  /** 两种状态的意思不一样，所以要写给读屏听 */
  'aria-label': string;
  ref?: Ref<HTMLButtonElement>;
}

/* 输入区右边的圆钮：发送和中止是同一个，换状态时箭头和方块互相变过去。暂时不能点用 aria-disabled（焦点不丢），点击由用的地方拦 */
export function ComposerSend({ state, className, ...rest }: ComposerSendProps) {
  return (
    <button type="button" className={cx('ll-send', className)} data-state={state} {...rest}>
      <svg className="ll-send-up" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 19V6M6.5 11.5L12 6l5.5 5.5" />
      </svg>
      <i className="ll-send-stop" aria-hidden="true" />
    </button>
  );
}

export interface MiniInputProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** 一句字（最淡、一行、放不下省略）；也可以放一个 <input className="ll-mini-input-el">，样子同 */
  children?: ReactNode;
  /** 右边的主要钮（<Button size="sm" variant="primary">） */
  action?: ReactNode;
}

/* 紧凑的一行：药丸、高 38，卡片里的输入入口；右边一个小号的主要钮。样式见 forms/composer.css */
export function MiniInput({ action, className, children, ...rest }: MiniInputProps) {
  return (
    <div className={cx('ll-mini-input', className)} {...rest}>
      <span className="ll-mini-input-text">{children}</span>
      {action}
    </div>
  );
}
