import { describe, expect, it } from 'vitest';
import { createRedactor } from '../core/index.js';
import { causeDepth, causeMessageChars, describeFailure } from './failure.js';

const token = '123456:TEST-token_abc';

function named(name: string, message: string, extra: object = {}, cause?: unknown): Error {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  error.name = name;
  return Object.assign(error, extra);
}

describe('describeFailure', () => {
  it(`最多列 ${causeDepth} 层，转圈的也停得下`, () => {
    const loop = named('Loop', 'loop');
    (loop as { cause?: unknown }).cause = loop;
    const layers = describeFailure(named('Outer', 'o', {}, loop)).cause!;
    expect(layers).toHaveLength(causeDepth);
    expect(layers.slice(0, -1).every((layer) => layer.message === undefined)).toBe(true);
    expect(layers.at(-1)).toEqual({ type: 'Loop', message: 'loop' });
  });

  it(`最里面的 message 压成一行、最多 ${causeMessageChars} 个字符；先抹 token 再截，截在 token 中间也不留半截`, () => {
    const prefix = 'x'.repeat(causeMessageChars - 10);
    const inner = named('Inner', `${prefix}\n/bot${token}/sendVideo`);
    const { cause } = describeFailure(named('Outer', 'o', {}, inner), createRedactor([token]));
    const message = cause![0]!.message!;
    expect([...message]).toHaveLength(causeMessageChars);
    expect(message).toBe(`${prefix} /bot***/s`);
    expect(message).not.toContain('123456');
  });
});
