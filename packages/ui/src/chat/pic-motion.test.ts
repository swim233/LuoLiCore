import { describe, expect, it } from 'vitest';
import { motionState } from './pic-motion';

const playing = { on: true, inView: true, pageVisible: true, held: false };

describe('motionState', () => {
  it('条件都满足才播', () => {
    expect(motionState(playing)).toBe('play');
  });
  it.each([{ inView: false }, { pageVisible: false }, { held: true }])('停住 %j', (patch) => {
    expect(motionState({ ...playing, ...patch })).toBe('pause');
  });
  it('动画关掉只显示缩略图', () => {
    expect(motionState({ ...playing, on: false })).toBe('off');
    expect(motionState({ ...playing, on: false, inView: false })).toBe('off');
  });
});
