/* 提示条摆在哪的算法，纯逻辑（量和写在 toast-place.ts） */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
/** 离窗口左、右、下各多少：提示条在左右之间居中 */
export interface Spot {
  left: number;
  right: number;
  bottom: number;
  /** 底下挨着「回到最新」的钮 */
  tight: boolean;
}

export function spotOf(o: {
  win: { width: number; height: number };
  /** 盖在对话上面的那一层停下来在哪：整页或者窗。foot 是它底边常驻的条多高，没有是 0 */
  front: (Box & { foot: number }) | null;
  chat: Box | null;
  /** 输入区的上沿；这个会话没有输入区是 null */
  inputTop: number | null;
  /** 「回到最新」的钮的上沿；没出现是 null */
  jumpTop: number | null;
}): Spot | null {
  const { front } = o;
  const on = front ?? o.chat;
  if (!on) return null;
  const up = (y: number, gap: number) => o.win.height - y + gap;
  const own = front
    ? up(front.bottom - front.foot, front.foot ? 14 : 28)
    : o.inputTop === null
      ? up(on.bottom, 28)
      : up(o.inputTop, 14);
  const jump = front || o.jumpTop === null ? 0 : up(o.jumpTop, 8);
  return {
    left: on.left,
    right: o.win.width - on.right,
    bottom: Math.max(own, jump),
    tight: jump > own,
  };
}

/** 换位置的样子。换了一层：在新地方重新淡入，不滑过去，路上会压住别的；同一层往上让：直接到位，底下的东西已经在那里了；往下回：滑过去 */
export type Move = 'cut' | 'snap' | 'glide';
export function moveOf(was: Spot | null, next: Spot | null, sameLayer: boolean): Move | null {
  if (was?.left === next?.left && was?.right === next?.right && was?.bottom === next?.bottom)
    return null;
  if (!was || !next || !sameLayer) return 'cut';
  return was.left === next.left && was.right === next.right && next.bottom < was.bottom
    ? 'glide'
    : 'snap';
}
