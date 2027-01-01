import { describe, expect, it } from 'vitest';
import { createTurns } from './lottie-turns';

function setup() {
  const take = createTurns();
  const started: string[] = [];
  return { started, ask: (name: string) => take(() => started.push(name)) };
}

describe('createTurns', () => {
  it('没轮到就让出的不再轮到，让出几次都不多放人', () => {
    const { started, ask } = setup();
    const a = ask('a');
    const b = ask('b');
    ask('c');
    ask('d');
    b();
    a();
    a();
    b();
    expect(started).toEqual(['a', 'c']);
  });
});
