import { describe, expect, it } from 'vitest';
import { parseCommand } from './command.js';

describe('认指令', () => {
  it('"/compact" 是指令 compact', () => {
    expect(parseCommand('/compact')).toBe('compact');
  });

  it.each(['/clearx', 'x /clear'])('%j 不是指令', (line) => {
    expect(parseCommand(line)).toBeUndefined();
  });
});
