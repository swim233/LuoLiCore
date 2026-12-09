import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from '../controls/cx';

export type TermKind = 'user' | 'luoli' | 'tool' | 'dim';

export interface TermProps extends HTMLAttributes<HTMLDivElement> {
  /** 名字一列的宽（任何 CSS 长度）；不写是 3.4em（三个汉字宽一点）。名字比这长的被截掉 */
  whoWidth?: string;
  /** 终端的根（要量它、往里放绝对定位的行的地方用） */
  ref?: Ref<HTMLDivElement>;
}

/* 终端：一行一行的记录。等宽字 13、行高 1.6；一行是一排四格：时间、名字、记号、正文。样式见 chat/term.css */
export function Term({ whoWidth, className, style, ...rest }: TermProps) {
  return (
    <div
      className={cx('ll-term', className)}
      style={whoWidth ? ({ '--ll-term-who-w': whoWidth, ...style } as CSSProperties) : style}
      {...rest}
    />
  );
}

export interface TermRowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** 哪一种：user 群友（名字用自己的颜色）、luoli 洛璃（名字和记号是金色，带抬起的面）、tool 工具调用（同洛璃，带抬起的面）、dim 状态和统计这类淡的一行（没有名字，正文第三档） */
  kind: TermKind;
  /** 时间（「23:37」，五个字符宽） */
  time?: ReactNode;
  /** 名字（user 是说话的人，luoli、tool 是助手的名字，dim 不写） */
  who?: ReactNode;
  /** 名字的颜色（只有 user 用；任何 CSS 颜色，也可以是 var(…)） */
  whoColor?: string;
  /** 记号；不写按种类画 user ›、luoli ✦、tool ◇、dim ·（内联的 SVG，不靠机器上装了什么字体）；写了照写（字符、图标都行） */
  mark?: ReactNode;
  /** 正在出字：正文后面一个闪的光标（关了动画时不闪） */
  live?: boolean;
  /** dim 这一行是出错：正文用危险色 */
  tone?: 'danger';
  /** 正文：库只管样子，里面写什么由用的地方给（可以用 TermTool、TermSum、TermResult） */
  children?: ReactNode;
}

/* 默认的记号：照设计稿里的字形量出来的大小和粗细（› 和 ◇ 是 JetBrains Maple Mono，✦ 是 DejaVu Sans；13 号字：› 4×6.25、✦ 9.0×9.25、◇ 8.0×8.12 线宽 1、· 直径 2.1），
   画成内联的 SVG，每台机器上都一样。画布的单位是 13 号字下的像素，大小用 em 写在 term.css 里，跟着字号走 */
const GLYPH: Record<TermKind, { box: string; node: ReactNode }> = {
  user: { box: '0 0 4 6.25', node: <path d="M0 0H1.55L4 3.125L1.55 6.25H0L2.45 3.125Z" /> },
  /* 四角星：比 icons 里的 Star4 胖一点，上下比左右长 2%（设计稿的 ✦ 字形 9.0×9.25，斜 45 度的腰宽 2.1，面积 22 平方像素） */
  luoli: {
    box: '-42 -42.7 84 85.4',
    node: (
      <path d="M0-42.7C2-19.4 19-2.05 42 0C19 2.05 2 19.4 0 42.7C-2 19.4-19 2.05-42 0C-19-2.05-2-19.4 0-42.7Z" />
    ),
  },
  tool: {
    box: '0 0 8.12 8.12',
    node: (
      <path
        d="M4.06 .71L7.41 4.06L4.06 7.41L.71 4.06Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
      />
    ),
  },
  dim: { box: '0 0 2.12 2.12', node: <circle cx="1.06" cy="1.06" r="1.06" /> },
};

function TermGlyph({ kind }: { kind: TermKind }) {
  const g = GLYPH[kind];
  return (
    <svg
      className="ll-trow-glyph"
      data-glyph={kind}
      viewBox={g.box}
      aria-hidden="true"
      focusable="false"
    >
      {g.node}
    </svg>
  );
}

/* 终端里的一行。种类照面板「此刻」里现有的那几种：群友的话（user）、洛璃的回复（luoli）、工具调用（tool）、状态和统计（dim：等待合并、思考了几秒、重试、出错、用时）。
   洛璃的行和工具的行带抬起的面（圆角 4）。名字、记号、正文由用的地方给 */
export function TermRow({
  kind,
  time,
  who,
  whoColor,
  mark,
  live,
  tone,
  className,
  style,
  children,
  ...rest
}: TermRowProps) {
  return (
    <div
      className={cx('ll-trow', className)}
      data-kind={kind}
      data-tone={tone}
      style={whoColor ? ({ '--ll-term-who': whoColor, ...style } as CSSProperties) : style}
      {...rest}
    >
      <span className="ll-trow-time">{time}</span>
      <span className="ll-trow-who">{who}</span>
      <span className="ll-trow-mark" aria-hidden="true">
        {mark ?? <TermGlyph kind={kind} />}
      </span>
      <span className="ll-trow-body">
        {children}
        {live && <i className="ll-term-cursor" aria-hidden="true" />}
      </span>
    </div>
  );
}

/** 正文里的工具名：工具色、加粗 */
export function TermTool({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cx('ll-term-tool', className)} {...rest} />;
}

/** 正文里的摘要（工具调用的参数、结果）：第三档 */
export function TermSum({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cx('ll-term-sum', className)} {...rest} />;
}

/** 正文里的结果：成功是成功色，bad 是危险色（「✓ 0.6s」「× 出错」），等宽字 */
export function TermResult({
  bad,
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { bad?: boolean }) {
  return (
    <span className={cx('ll-term-result', className)} data-bad={bad ? '' : undefined} {...rest} />
  );
}
