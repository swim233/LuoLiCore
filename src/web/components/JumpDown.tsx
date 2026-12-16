import { Badge, Button } from '@luoli/ui/controls';
import { IconChevronDown } from '@luoli/ui/icons';
import { motionOn } from '@luoli/ui/motion';
import { maxScrollTop, sliderOf } from '@luoli/ui/slide';
import type { EndReason } from '@luoli/ui/slide';
import { JUMP_MS, jumpCount, jumpHop } from './jump-rules';

/* 「到底部」的钮：往上翻离开底部时浮在滚动区的右下角，点了回到最底下。会话卡片的时间线、会话全屏的时间线、「此刻」的终端（小窗和全屏）三处用这一个，
   一个样子、一个规矩（什么时候出现、点了怎么走在 jump-rules.ts，样式在 styles/jump-down.css）。
   - 样子：Telegram 那样的圆形毛玻璃钮，中间一个向下的箭头；
   - 出现、消失：淡入淡出加挪几像素；关了动画时直接出现、消失；不出现时不接鼠标、Tab 走不到（inert）；
   - 数字：这个会话的未读数，右上角的一枚小圆标，和列表里的同一个数、同一个颜色（金色）；0 不写；网页会话（没有未读）、终端里都不带数字；
   位置不在这里定：钮是绝对定位的（.jump-down），放它的地方在样式里写（离右边、下边的距离，按刻度）。 */
export function JumpDown({
  shown,
  count = 0,
  onClick,
}: {
  /** 出不出现（jump-rules.ts 的 jumpShown） */
  shown: boolean;
  /** 这个会话的未读数；0、不传不写 */
  count?: number;
  onClick: () => void;
}) {
  const n = jumpCount(count);
  const name = n ? `回到最新，${count} 条未读` : '回到最新';
  return (
    <Button
      variant="glass"
      className="jump-down"
      data-shown={shown ? '' : undefined}
      inert={!shown}
      title="回到最新"
      aria-label={name}
      onClick={onClick}
    >
      <IconChevronDown />
      {n && <Badge className="jump-badge">{n}</Badge>}
    </Button>
  );
}

/** 点了「到底部」：滚到最底下。离底不超过两屏的平滑滚过去（途中内容在长就每帧重算目标，用户自己操作就放手）；更远的先跳到离底一屏的地方再滑完。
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
  slider.to(bottom, { kind: 'ease', ms: JUMP_MS }, o.onEnd);
}
