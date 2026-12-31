import { Component } from 'react';
import type { ReactNode, RefObject } from 'react';
import { SOFT, softSteps } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { ghostOf } from '../../shell/ghost';
import { logOf } from './ConvPane';

const OUT_MS = 110;
const IN_MS = 200;
const RISE = 14;

const fadeIn = (el: HTMLElement) =>
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: IN_MS, easing: 'ease-out' });
const rise = (el: HTMLElement) =>
  el.animate([{ transform: `translateY(${RISE}px)` }, { transform: 'none' }], {
    duration: SOFT.ms,
    easing: softSteps(RISE),
  });

/** 等了一会儿才取到的消息：淡进来 */
export function enterLog(log: HTMLElement | null) {
  if (!log || !motionOn()) return;
  fadeIn(log);
  rise(log);
}

/** 中间的对话外面的一层。换会话（id 变了）时旧的淡出、新的淡入并上移到位；旧的是换掉之前的样子的副本 */
export class ConvSwap extends Component<{
  id: string;
  box: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}> {
  override getSnapshotBeforeUpdate(prev: { id: string }): HTMLElement | null {
    const el = this.props.box.current;
    if (prev.id === this.props.id || !el || !motionOn()) return null;
    const ghost = ghostOf(el, el.parentElement!, el.offsetWidth, el.offsetHeight);
    ghost.classList.add('chat-ghost');
    /* 上一次还没淡完又换：从眼前的样子接着淡 */
    ghost
      .animate([{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }], {
        duration: OUT_MS,
        easing: 'ease-out',
        fill: 'forwards',
      })
      .finished.finally(() => ghost.remove());
    return ghost;
  }

  override componentDidUpdate(_prev: unknown, _state: unknown, ghost: HTMLElement | null) {
    const el = this.props.box.current;
    if (!ghost || !el) return;
    for (const a of el.getAnimations()) a.cancel();
    fadeIn(el);
    const log = logOf(this.props.box);
    if (log) rise(log);
  }

  override render() {
    return (
      <div className="chat" ref={this.props.box}>
        {this.props.children}
      </div>
    );
  }
}
