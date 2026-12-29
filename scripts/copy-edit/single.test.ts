import { expect, it } from 'vitest';
import { claim } from './single.js';

const root = (name: string) => `/没有这个目录/${process.pid}/${name}`;

it('同一个工作区的第二份拿到第一份的地址；别的工作区不受影响', async () => {
  expect(await claim(root('a'), 'http://127.0.0.1:1')).toBeUndefined();
  expect(await claim(root('a'), 'http://127.0.0.1:2')).toBe('http://127.0.0.1:1');
  expect(await claim(root('b'), 'http://127.0.0.1:3')).toBeUndefined();
});
