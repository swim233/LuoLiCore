import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerDetail, WorkerRow } from '../../server/types';
import { ApiError } from './api';
import type { Api } from './api';
import { bindApi } from './sync';
import { applyWorkers, fetchDetail, openWorker, putWorker, workers } from './workers';

/* worker 的数据层：一个 worker 只往后走，迟到的行盖不掉新的；断线期间漏掉的，连上以后补取 */

const row = (ref: string, more: Partial<WorkerRow> = {}): WorkerRow => ({
  ref,
  conversationId: 'c1',
  replyId: 'r1',
  excerpt: '查天气',
  status: 'background',
  startedAt: '2026-01-01T00:00:00.000Z',
  ...more,
});
const detail = (ref: string, more: Partial<WorkerRow> = {}): WorkerDetail => ({
  ...row(ref, more),
  instructions: '查天气',
  steps: [],
  files: [],
});

const api = { worker: vi.fn(), stopWorker: vi.fn() };
const status = (ref: string) => workers.get().rows[ref]?.status;
const settle = () => vi.advanceTimersByTimeAsync(0);
const initial = workers.get();

beforeEach(() => {
  vi.useFakeTimers();
  bindApi(api as unknown as Api);
  workers.set({ ...initial });
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('一个 worker 只往后走', () => {
  it('结束了的不会被迟到的行盖回执行中', () => {
    putWorker(row('#1', { status: 'aborted' }));
    putWorker(row('#1'));
    expect(status('#1')).toBe('aborted');
  });
});

describe('断线期间结束的', () => {
  it('不在正做的里面：取一次详情补上最后的样子', async () => {
    putWorker(row('#1'));
    api.worker.mockResolvedValue(detail('#1', { status: 'completed' }));
    workers.set({ unknown: { '#2': true } });
    applyWorkers([]);
    expect(workers.get().unknown).toEqual({});
    await settle();
    expect(status('#1')).toBe('completed');
  });
});

describe('详情', () => {
  it('核心服务说没有：当清理掉了', async () => {
    putWorker(row('#1'));
    api.worker.mockRejectedValue(new ApiError('未找到此 worker', 404));
    await fetchDetail('#1');
    expect(workers.get().cleared['#1']).toBe(true);
    expect(status('#1')).toBeUndefined();
  });

  it('没取到、还在取的详情（详情窗开着的、时间线里展开的）：连上以后再取一次，清理掉了的不取', async () => {
    const down = new ApiError('与核心服务的连接中断', 0);
    api.worker.mockRejectedValue(down);
    // 时间线里展开的：结束了、早就从「此刻」收走了的
    putWorker(row('#fold', { status: 'completed' }));
    await fetchDetail('#fold');
    openWorker('#open');
    await fetchDetail('#open');
    // 先是没取到，后来核心服务说没有
    await fetchDetail('#gone');
    api.worker.mockRejectedValueOnce(new ApiError('未找到此 worker', 404));
    await fetchDetail('#gone');
    let fail!: (e: Error) => void;
    api.worker.mockReturnValueOnce(new Promise((_, r) => (fail = r)));
    void fetchDetail('#slow');

    api.worker.mockClear();
    api.worker.mockImplementation(async (ref: string) => detail(ref, { status: 'completed' }));
    applyWorkers([]);
    fail(down);
    await settle();
    expect(api.worker.mock.calls.map(([ref]) => ref).sort()).toEqual(['#fold', '#open', '#slow']);
    expect(Object.keys(workers.get().details).sort()).toEqual(['#fold', '#open', '#slow']);
    expect(workers.get().errors['#fold']).toBeUndefined();
    expect(workers.get().leaving).toEqual({});
  });
});
