import { describe, expect, it } from 'vitest';
import { createRedactor } from '../core/index.js';
import { causeMessageChars, describeFailure } from './failure.js';

const token = '123456:TEST-token_abc';

function named(name: string, message: string, extra: object = {}, cause?: unknown): Error {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  error.name = name;
  return Object.assign(error, extra);
}

describe('describeFailure', () => {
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
