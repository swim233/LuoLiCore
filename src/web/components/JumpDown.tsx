import type { CSSProperties } from 'react';
import { Button } from '@luoli/ui/controls';
import { softSteps } from '@luoli/ui/easing';
import { IconChevronDown } from '@luoli/ui/icons';
import { motionOn } from '@luoli/ui/motion';
import { maxScrollTop, SLIDE_PUSH_TAU, sliderOf } from '@luoli/ui/slide';
import type { EndReason } from '@luoli/ui/slide';
import { jumpCount, jumpHop } from './jump-rules';

/** 「回到最新」的钮：往上翻离开底部时浮在滚动区下面正中（什么时候出现、点了怎么走见 jump-rules.ts）。
    count 是这个会话的未读数，写在钮里，0 不写。不出现时点不到、Tab 走不到。放它的地方要是定位的，离下边多远在 styles/jump-down.css */
export function JumpDown({
  shown,
  count = 0,
  onClick,
}: {
  shown: boolean;
  count?: number;
  onClick: () => void;
}) {
  const n = jumpCount(count);
  return (
    <Button
      variant="glass"
      className="jump-down"
      data-shown={shown ? '' : undefined}
      inert={!shown}
      title="回到最新"
      aria-label={n ? `回到最新，${count} 条未读` : '回到最新'}
      onClick={onClick}
      /* 带字，上来的 12 像素只走整格 */
      style={{ '--jump-ease': softSteps(12) } as CSSProperties}
    >
      <IconChevronDown />
      {n && <span>{n}</span>}
    </Button>
  );
}

/** 点了「回到最新」：滚到最底下。离底不超过两屏的平滑滚过去（途中内容在长就每帧重算目标，用户自己操作就放手）；更远的先跳到离底一屏的地方再滑完。
    关了动画时直接到底。bottom 是「最底下」的位置（每帧重取，默认滚动区的最大 scrollTop）；onEnd 收到 'done'（到了）、'cancel'（用户放手）、'replace'（被别的滑动接走） */
export function jumpToBottom(
  el: HTMLElement,
  o: { bottom?: () => number; onEnd?: (r: EndReason) => void } = {},
) {
  const bottom = o.bottom ?? (() => maxScrollTop(el));
  const slider = sliderOf(el);
  if (!motionOn()) {
    slider.cancel();
    el.scrollTop = bottom();
    o.onEnd?.('done');
    return;
  }
  const hop = jumpHop(bottom() - el.scrollTop, el.clientHeight);
  if (hop > 0) el.scrollTop += hop;
  slider.to(bottom, { kind: 'exp', tau: SLIDE_PUSH_TAU, passthrough: true }, o.onEnd);
}
