import { Component, Fragment } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { copyText } from '@luoli/ui/clipboard';
import { Button, Empty, IconButton } from '@luoli/ui/controls';
import { IconMin } from '@luoli/ui/icons';
import { toast } from '@luoli/ui/overlay';
import { devSlot } from '../lib/dev-slot';
import { closePop } from '../state/now-pop';
import type { WidgetDef } from '../widgets/types';
import { MOON_PATH } from './badge/geometry';
import { errorReport } from './error-report';

/* 出错兜底：组件在渲染、副作用里抛错时只换掉出错的那一块，不整页白屏。原因由 React 写进浏览器的控制台，不往外发。
   事件处理、定时器里抛的错 React 的边界接不到（那种本来也不会白屏） */

/* 重新加载后这么久以内又出错，算「仍然出错」 */
const AGAIN_MS = 5000;
/* 「刷新页面」换在「重新加载」原来的位置上，刚出现的这么久里不理点击：双击、连点的后几下不是冲着它来的 */
const RELOAD_ARM_MS = 600;

/** 一个窗口出错时的标题和说明 */
export const windowText = (def: WidgetDef) => ({
  title: `「${def.name}」显示出错`,
  note: `其他窗口不受影响。${def.errorNote ?? ''}`,
});

const PANEL_TEXT = {
  title: '面板显示出错',
  note: '面板出错不影响核心服务。重新加载会保留未发送的消息，正在输入的设置项会丢失。',
};
const AGAIN_NOTE =
  '重新加载后仍然出错。刷新页面会丢失未发送的消息和未保存的设置，并中止正在生成的回复。';

/* 按住回车、空格的自动重复不按下任何钮 */
const ignoreRepeat = (e: { repeat: boolean; key: string; preventDefault(): void }) => {
  if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
};

/* 只拦按在这个元素自己身上的：它可能是整个全屏窗口，里面输入框的自动重复要照常 */
function ignoreOwnRepeat(e: KeyboardEvent) {
  if (e.target === e.currentTarget) ignoreRepeat(e);
}

/* 开发模式的抛错开关（dev/crash.tsx），正式构建里没有 */
const probe = (at: string) => devSlot.crash && <devSlot.crash.Probe at={at} />;

type Props = {
  /** 出错的地方，开发模式的抛错开关认它 */
  at: string;
  /** 这一块的元素：出错前焦点在它里面时，落到「重新加载」上 */
  scope: () => Element | null;
  /** 接住时，清掉里面的东西留在外面的状态 */
  onError?: () => void;
  children: ReactNode;
} & (
  | { kind: 'card' | 'full' | 'pop'; title: string; note: string }
  | { kind: 'panel'; title?: never; note?: never }
);
interface State {
  failed: boolean;
  error: unknown;
  componentStack: string;
  again: boolean;
  /** 重新加载一次加一，里面整个重建 */
  attempt: number;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, error: null, componentStack: '', again: false, attempt: 0 };
  private retriedAt = -Infinity;
  private againAt = -Infinity;
  private main: HTMLButtonElement | null = null;
  private box: HTMLDivElement | null = null;

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failed: true, error, componentStack: '', again: false };
  }

  /* 在换掉 DOM 之前看焦点在不在这一块里 */
  getSnapshotBeforeUpdate(_: Props, prev: State): boolean {
    if (!this.state.failed && !prev.failed) return false;
    return !!this.props.scope()?.contains(document.activeElement);
  }

  /* 仍然出错时焦点落在提示上而不是钮上，随手的、按住的回车就不会刷新页面 */
  componentDidUpdate(_: Props, prev: State, hadFocus?: boolean) {
    if (!hadFocus) return;
    const { failed, error, again } = this.state;
    if (!failed) {
      if (prev.failed) this.refocus();
    } else if (again) {
      if (!prev.again) this.box?.focus({ preventScroll: true });
    } else if (!prev.failed || prev.error !== error) this.main?.focus({ preventScroll: true });
  }

  componentDidCatch(_: Error, info: ErrorInfo) {
    devSlot.crash?.caught(this.props.at);
    this.props.onError?.();
    const now = performance.now();
    const again = now - this.retriedAt < AGAIN_MS;
    if (again) this.againAt = now;
    this.setState({ componentStack: info.componentStack ?? '', again });
  }

  /* 重新加载好了，焦点回到这一块上：全屏层、小窗自己能接焦点；卡片给「全屏」钮，整页给顶栏的状态钮 */
  private refocus() {
    const el = this.props.scope();
    const to = el?.matches('[tabindex]')
      ? el
      : el?.querySelector('.dk-btns > :last-child, #top-status .sb-hit');
    if (!(to instanceof HTMLElement)) return;
    /* 回车可能还按着，接着的自动重复不能按下刚拿到焦点的钮 */
    const release = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      to.removeEventListener('keydown', ignoreOwnRepeat);
      to.removeEventListener('keyup', release);
    };
    to.addEventListener('keydown', ignoreOwnRepeat);
    to.addEventListener('keyup', release);
    to.focus({ preventScroll: true });
  }

  private retry = () => {
    this.retriedAt = performance.now();
    this.setState((s) => ({ failed: false, error: null, again: false, attempt: s.attempt + 1 }));
  };

  private justAgain = () => performance.now() - this.againAt < RELOAD_ARM_MS;

  private reload = () => {
    if (!this.justAgain()) location.reload();
  };

  private copy = async () => {
    if (await copyText(errorReport(this.state.error, this.state.componentStack))) toast('已复制');
  };

  render() {
    const { failed, again, attempt } = this.state;
    if (!failed)
      return (
        <Fragment key={attempt}>
          {probe(this.props.at)}
          {this.props.children}
        </Fragment>
      );
    const { kind } = this.props;
    const { title, note } = this.props.kind === 'panel' ? PANEL_TEXT : this.props;
    const size = kind === 'card' ? 'sm' : 'md';
    return (
      <div className="err" data-kind={kind} role="alert" onKeyDown={ignoreRepeat}>
        {/* 「此刻」小窗的「收起」钮在内容里，跟着内容一起没了，这里补一个 */}
        {kind === 'pop' && (
          <IconButton className="err-close" aria-label="收起" title="收起" onClick={closePop}>
            <IconMin />
          </IconButton>
        )}
        <div
          className="err-box"
          tabIndex={-1}
          ref={(el) => {
            this.box = el;
          }}
        >
          <svg className="err-moon" viewBox="-42 -34 80 80" aria-hidden="true">
            <path d={MOON_PATH} />
          </svg>
          <Empty
            flat
            title={title}
            action={
              <div className="err-btns">
                <Button
                  ref={(el) => {
                    this.main = el;
                  }}
                  size={size}
                  variant={kind === 'panel' ? 'primary' : 'soft'}
                  onClick={again ? this.reload : this.retry}
                  /* 不理的那几下点击也不让钮拿到焦点 */
                  onMouseDown={(e) => again && this.justAgain() && e.preventDefault()}
                >
                  {again ? '刷新页面' : '重新加载'}
                </Button>
                <Button size={size} variant="ghost" onClick={() => void this.copy()}>
                  复制错误信息
                </Button>
              </div>
            }
          >
            {again ? AGAIN_NOTE : note}
          </Empty>
        </div>
      </div>
    );
  }
}

/* 不出提示的兜底：出错的那一小块换成 fallback（标题栏里的一项不画、资料卡退成头像、看图层收起）。
   resetKey 变成另一个真值时（看图层再次打开）重新画 */
export class Catch extends Component<
  {
    at: string;
    fallback?: ReactNode;
    onError?: () => void;
    resetKey?: unknown;
    children: ReactNode;
  },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    devSlot.crash?.caught(this.props.at);
    this.props.onError?.();
  }
  componentDidUpdate(prev: { resetKey?: unknown }) {
    if (this.state.failed && this.props.resetKey && prev.resetKey !== this.props.resetKey)
      this.setState({ failed: false });
  }
  render() {
    if (this.state.failed) return this.props.fallback ?? null;
    return (
      <>
        {probe(this.props.at)}
        {this.props.children}
      </>
    );
  }
}

/* 部件定义里算标题小字、标签、钮的几个函数是外壳直接调的，边界接不到，抛错时当作没有 */
export function quietly<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (e) {
    console.error(e);
    return fallback;
  }
}
