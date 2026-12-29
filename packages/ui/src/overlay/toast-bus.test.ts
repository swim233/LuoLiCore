import { describe, expect, it } from 'vitest';
import { createToastBus } from './toast-bus';
import type { ToastCommand } from './toast-bus';

/* toast 的指令缓冲：纯逻辑，不碰 DOM。试的是「没人接着时存着、有人接上时补发」的各种情况 */
const put = (id: string, item = id): ToastCommand<string> => ({ type: 'put', id, item });

function setup() {
  const bus = createToastBus<string>();
  const got: ToastCommand<string>[] = [];
  const sink = (c: ToastCommand<string>) => void got.push(c);
  return { bus, got, sink };
}

describe('没人接着时：先存着', () => {
  it('接上以后按顺序补发，之后的直接送过去', () => {
    const { bus, got, sink } = setup();
    bus.post(put('a'));
    bus.post(put('b'));
    expect(got).toEqual([]);
    expect(bus.pending()).toBe(2);
    bus.attach(sink);
    expect(got.map((c) => c.type === 'put' && c.id)).toEqual(['a', 'b']);
    expect(bus.pending()).toBe(0);
    bus.post(put('c'));
    expect(got.map((c) => c.type === 'put' && c.id)).toEqual(['a', 'b', 'c']);
  });
  it('同一个 id 的 put 合并成一条：后面的盖前面的，位置不变', () => {
    const { bus, got, sink } = setup();
    bus.post(put('a', '一'));
    bus.post(put('b'));
    bus.post(put('a', '二'));
    expect(bus.pending()).toBe(2);
    bus.attach(sink);
    expect(got).toEqual([put('a', '二'), put('b')]);
  });
});
