import { describe, expect, it } from 'vitest';
import { moveOf, spotOf } from './toast-spot';

const win = { width: 1800, height: 1000 };
const chat = { left: 300, top: 12, right: 1400, bottom: 988 };
const base = { win, front: null, chat, inputTop: 900, jumpTop: null };

describe('提示条摆在哪', () => {
  it('对着对话，在输入区上面 14；「回到最新」的钮在时在它上面 8；没有输入区时离对话的底边 28', () => {
    expect(spotOf(base)).toEqual({ left: 300, right: 400, bottom: 114, tight: false });
    expect(spotOf({ ...base, jumpTop: 850 })).toMatchObject({ bottom: 158, tight: true });
    expect(spotOf({ ...base, inputTop: null })!.bottom).toBe(40);
    expect(spotOf({ ...base, inputTop: null, jumpTop: 938 })!.bottom).toBe(70);
  });

  it('有一层盖在上面时对着它，离底 28；底边有常驻的条时在条上面 14；下面的对话不管', () => {
    const front = { left: 360, top: 120, right: 1440, bottom: 880, foot: 0 };
    const over = { ...base, front, jumpTop: 100 };
    expect(spotOf(over)).toEqual({ left: 360, right: 360, bottom: 148, tight: false });
    expect(spotOf({ ...base, front: { ...front, foot: 64 } })!.bottom).toBe(198);
  });

  it('对话和别的都没有（登录页）：用默认的位置', () => {
    expect(spotOf({ ...base, chat: null })).toBeNull();
  });
});

describe('提示条怎么换位置', () => {
  const a = { left: 300, right: 400, bottom: 114, tight: false };
  it.each([
    ['没变', a, { ...a }, true, null],
    ['同一层往上让', a, { ...a, bottom: 158, tight: true }, true, 'snap'],
    ['同一层往下回', { ...a, bottom: 158, tight: true }, a, true, 'glide'],
    ['同一层左右变了', a, { ...a, left: 200, bottom: 40 }, true, 'snap'],
    ['换了一层', a, { left: 360, right: 360, bottom: 40, tight: false }, false, 'cut'],
  ] as const)('%s', (_name, was, next, same, move) => {
    expect(moveOf(was, next, same)).toBe(move);
  });
});
