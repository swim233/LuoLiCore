import { describe, expect, it, vi } from 'vitest';
import { auth } from '../model/auth';
import { openWorker, workers } from '../model/workers';
import { leavePanel } from './leave';

/* 面板要走了（退出登录、被撤掉登录）：盖在页面上的东西先收起，不能留在登录页上 */

// 整页的收回要浏览器，这里当它马上走完
vi.mock('./actions', () => ({ closeFull: vi.fn(async () => {}) }));

describe('换成登录页', () => {
  it('开着的 worker 详情窗先关掉', async () => {
    openWorker('#1');
    await leavePanel('expired');
    expect(workers.get().detail.open).toBe(false);
    expect(auth.get()).toMatchObject({ phase: 'login', hint: 'expired' });
  });
});
