import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLink } from './link';
import { bindApi } from './sync';
import { fakeApi, tick } from './test-kit';
import { ensureGroups, ensureUsers, resetUsers } from './users';

vi.mock('@luoli/ui/overlay', () => ({ toast: vi.fn() }));

/* 选人、选群的名单：什么时候取。接口换成假的，每次调用由测试决定什么时候回 */
let calls: { ok(): void; fail(): void }[] = [];
const ask = () =>
  new Promise<{ users: []; groups: [] }>((ok, fail) =>
    calls.push({
      ok: () => ok({ users: [], groups: [] }),
      fail: () => fail(new Error('断了')),
    }),
  );

beforeEach(() => {
  setLink('ready');
  calls = [];
  resetUsers();
  bindApi(fakeApi({ telegramUsers: ask, telegramGroups: ask }).api);
});

describe.each([
  ['用户', ensureUsers],
  ['群', ensureGroups],
])('名单（%s）没取到', (_name, ensure) => {
  it('再打开那一页时重新取；取着的时候不重复取，取到以后不再取', async () => {
    ensure();
    calls[0]!.fail();
    await tick();
    ensure();
    ensure();
    expect(calls).toHaveLength(2);
    calls[1]!.ok();
    await tick();
    ensure();
    expect(calls).toHaveLength(2);
  });

  it('重连以后重新取；取着的时候断线重连、那次又没取到的也再取一次', async () => {
    ensure();
    calls[0]!.fail();
    await tick();
    setLink('down');
    setLink('ready');
    expect(calls).toHaveLength(2);
    // 这一次还没回来就又断了一次
    setLink('down');
    setLink('ready');
    expect(calls).toHaveLength(2);
    calls[1]!.fail();
    await tick();
    expect(calls).toHaveLength(3);
    calls[2]!.ok();
    await tick();
    setLink('down');
    setLink('ready');
    expect(calls).toHaveLength(3);
  });

  it('没打开过的页面，重连时不取', () => {
    setLink('down');
    setLink('ready');
    expect(calls).toHaveLength(0);
  });
});
