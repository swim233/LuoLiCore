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
  it('没有底层错误时只有类型与消息；不是 Error 时只有消息', () => {
    expect(describeFailure(named('Error', '出错了'))).toEqual({ type: 'Error', message: '出错了' });
    expect(describeFailure('坏了')).toEqual({ message: '坏了' });
  });

  it('沿着 cause 往下走，没有 cause 时看 originalError；只有最里面那一层带 message', () => {
    const socket = named('SocketError', 'other side\nclosed', {
      code: 'UND_ERR_SOCKET',
      socket: {},
    });
    const network = named('NetworkError', 'Network error', {
      code: 'NETWORK_ERROR',
      originalError: socket,
    });
    const outer = named('FileSendError', '连不上 Telegram', {}, network);

    expect(describeFailure(outer)).toEqual({
      type: 'FileSendError',
      message: '连不上 Telegram',
      cause: [
        { type: 'NetworkError', code: 'NETWORK_ERROR' },
        { type: 'SocketError', code: 'UND_ERR_SOCKET', message: 'other side closed' },
      ],
    });
  });

  it('只取字符串的 code、数字的 status', () => {
    const inner = named('X', 'x', { code: 42, status: 502 });
    expect(describeFailure(named('Outer', 'o', {}, inner)).cause).toEqual([
      { type: 'X', status: 502, message: 'x' },
    ]);
  });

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
