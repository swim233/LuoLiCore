import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { setRef } from '../set-ref';
import { Button } from './Button';
import type { ButtonProps } from './Button';
import { coverPrev } from './confirm-cover';
import type { Cover } from './confirm-cover';

export interface ConfirmButtonProps extends Omit<ButtonProps, 'onClick' | 'pressed'> {
  /** 第二次点（确认）时调用 */
  onConfirm: () => void;
  /** 等待确认时按钮上的字（默认是「再点一次」） */
  armedLabel?: ReactNode;
  /** 等待确认多久（毫秒，默认 3000），过了就恢复 */
  timeout?: number;
  /** 会推开前面那颗钮的才用，写了就不看 armedLabel：等待确认时原来的字不动，前面多出这几个字，盖住前面紧挨着的那颗钮
      （它先淡掉，盖着的时候点不到、Tab 走不到、读屏读不到）。children 只能是文字；写了 aria-label 的，等待确认时读屏的名字前面也多出这几个字 */
  armedPrefix?: string;
}

const GUARD_MS = 300;
/** 逐下问：这一下点击是变成等待确认（arm）、确认（confirm），还是不算（null）。
    变样以后 300 毫秒内的不算，双击、连点的第二下不会立刻执行；执行过一次以后要停手满 300 毫秒，下一下才算第一次点，一直快点只执行一次 */
export function createConfirmClicks() {
  let armedAt = 0;
  /* 执行的那一下，和接着没停手的最后一下 */
  let busyAt = -Infinity;
  return (armed: boolean, now: number): 'arm' | 'confirm' | null => {
    if (armed) {
      if (now - armedAt < GUARD_MS) return null;
      busyAt = now;
      return 'confirm';
    }
    if (now - busyAt < GUARD_MS) {
      busyAt = now;
      return null;
    }
    armedAt = now;
    return 'arm';
  };
}

/* 两步确认的按钮：第一次点，变成等待确认的样子（data-armed：字是提醒色，底下一条细线在 timeout 里走完），字换成 armedLabel；
   之后到 timeout 内再点才调用 onConfirm，点得太快的不算（createConfirmClicks）；超时、点了别处、焦点离开，按钮都恢复原样。
   键盘一样：回车或空格点一下，再按一次确认；按住回车只算一次（repeat-guard.ts）。样式见 controls/button.css。
   换字以后钮会变宽：旁边没有别的钮，摆成右沿不动、往左长；会推开前面那颗钮的写 armedPrefix（confirm-cover.ts）。 */
export function ConfirmButton({
  onConfirm,
  armedLabel = '再点一次',
  timeout = 3000,
  armedPrefix,
  variant,
  children,
  onBlur,
  style,
  ref,
  'aria-label': name,
  ...rest
}: ConfirmButtonProps) {
  const [armed, setArmed] = useState(false);
  const own = useRef<HTMLButtonElement | null>(null);
  const [read] = useState(createConfirmClicks);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), timeout);
    const away = (e: PointerEvent) => {
      if (!own.current?.contains(e.target as Node)) setArmed(false);
    };
    document.addEventListener('pointerdown', away, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', away, true);
    };
  }, [armed, timeout]);
  const covers = armedPrefix !== undefined;
  const more = useRef<HTMLSpanElement>(null);
  const cover = useRef<Cover | null>(null);
  useLayoutEffect(() => {
    if (!covers) return;
    const c = coverPrev(own.current!, more.current!);
    cover.current = c;
    return () => {
      cover.current = null;
      c.end();
    };
  }, [covers]);
  useLayoutEffect(() => cover.current?.show(armed), [armed]);
  /* 合并外面传进来的 ref：函数要稳定（依赖 ref），不然每次渲染都是新的函数，React 会先传 null 再传元素 */
  const setRefs = useCallback(
    (el: HTMLButtonElement | null) => {
      own.current = el;
      setRef(ref, el);
    },
    [ref],
  );
  return (
    <Button
      {...rest}
      ref={setRefs}
      aria-label={name && armed && armedPrefix ? armedPrefix + name : name}
      variant={variant}
      data-armed={armed ? '' : undefined}
      style={armed ? ({ '--ll-confirm-ms': `${timeout}ms`, ...style } as CSSProperties) : style}
      onBlur={(e) => {
        setArmed(false);
        onBlur?.(e);
      }}
      onClick={() => {
        const click = read(armed, Date.now());
        if (!click) return;
        setArmed(click === 'arm');
        if (click === 'confirm') onConfirm();
      }}
    >
      {covers ? (
        <span>
          <span ref={more} hidden>
            {armedPrefix}
          </span>
          {children}
        </span>
      ) : armed ? (
        armedLabel
      ) : (
        children
      )}
    </Button>
  );
}
