import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerDetail, WorkerRow } from '../../server/types';
import { ApiError } from './api';
import type { Api } from './api';
import { bindApi } from './sync';
import {
  applyWorkers,
  confirmWorker,
  fetchDetail,
  newerOf,
  openWorker,
  putWorker,
  stopWorker,
  workers,
} from './workers';

/* worker 的数据层：一个 worker 只往后走（旧的历史、迟到的行盖不掉新的），断线期间结束的补取最后的样子、取不到就不再当执行中，
   结束推两次只走一次收起，中止撞上已经结束、清理掉了的 */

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
  it('两份对不上时取走得远的那一份', () => {
    const done = row('#1', { status: 'completed' });
    const old = row('#1', { status: 'running' });
    expect(newerOf(done, old)).toBe(done);
    expect(newerOf(old, done)).toBe(done);
    const step3 = row('#1', { step: 3 });
    expect(newerOf(row('#1', { step: 2 }), step3)).toBe(step3);
  });

  it('取的那一份没有标题、摘要时用另一份的：摘要晚到，推送错过了、历史里有', () => {
    const live = row('#1', { status: 'completed' });
    const base = row('#1', { status: 'completed', title: '营地对照', summary: '可过夜的有 12 个' });
    expect(newerOf(live, base)).toMatchObject({ title: '营地对照', summary: '可过夜的有 12 个' });
  });

  it('结束了的不会被迟到的行盖回执行中', () => {
    putWorker(row('#1', { status: 'aborted' }));
    putWorker(row('#1'));
    expect(status('#1')).toBe('aborted');
  });

  it('结束推两次只走一次收起', () => {
    putWorker(row('#1'));
    putWorker(row('#1', { status: 'aborted' }));
    vi.advanceTimersByTime(1700);
    expect(workers.get().leaving['#1']).toBe('gone');
    putWorker(row('#1', { status: 'aborted' }));
    expect(workers.get().leaving['#1']).toBe('gone');
    vi.advanceTimersByTime(300);
    expect(workers.get().leaving['#1']).toBeUndefined();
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

  it.each([
    ['清理掉了', new ApiError('未找到此 worker', 404), 'cleared'],
    ['取不到', new ApiError('与核心服务的连接中断', 0), 'unknown'],
  ] as const)('%s：不再当执行中', async (_, error, mark) => {
    putWorker(row('#1'));
    api.worker.mockRejectedValue(error);
    applyWorkers([]);
    await settle();
    expect(status('#1')).toBeUndefined();
    expect(workers.get()[mark]['#1']).toBe(true);
  });

  it('取的时候又推来了新的：以推来的为准', async () => {
    let back!: (d: WorkerDetail) => void;
    api.worker.mockReturnValue(new Promise((r) => (back = r)));
    putWorker(row('#1'));
    void confirmWorker('#1');
    putWorker(row('#1', { step: 3 }));
    back(detail('#1'));
    await settle();
    expect(workers.get().rows['#1']?.step).toBe(3);
  });
});

describe('详情', () => {
  it('同时只取一次，取的时候又要取就在回来以后再取一次', async () => {
    let back!: (d: WorkerDetail) => void;
    api.worker.mockReturnValue(new Promise((r) => (back = r)));
    void fetchDetail('#d');
    void fetchDetail('#d');
    void fetchDetail('#d');
    expect(api.worker).toHaveBeenCalledTimes(1);
    putWorker(row('#d', { step: 1 }));
    api.worker.mockResolvedValue(detail('#d', { step: 2 }));
    back(detail('#d'));
    await settle();
    expect(api.worker).toHaveBeenCalledTimes(2);
    // 详情走得更远时，那一行跟着更新
    expect(workers.get().rows['#d']?.step).toBe(2);
  });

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

describe('中止', () => {
  it('上一次还没回来时再点不重复发', () => {
    api.stopWorker.mockReturnValue(new Promise(() => {}));
    void stopWorker('#once');
    void stopWorker('#once');
    expect(api.stopWorker).toHaveBeenCalledTimes(1);
  });

  it('中止了：写上返回的那一行', async () => {
    putWorker(row('#1'));
    api.stopWorker.mockResolvedValue(row('#1', { status: 'aborted' }));
    await stopWorker('#1');
    expect(status('#1')).toBe('aborted');
  });

  it('清理掉了的', async () => {
    putWorker(row('#1'));
    api.stopWorker.mockRejectedValue(new ApiError('未找到此 worker', 404));
    await stopWorker('#1');
    expect(workers.get().cleared['#1']).toBe(true);
    expect(status('#1')).toBeUndefined();
  });

  it('点的时候已经结束：写几秒，并补上最后的样子', async () => {
    putWorker(row('#1'));
    api.stopWorker.mockRejectedValue(new ApiError('此 worker 已结束', 409));
    api.worker.mockResolvedValue(detail('#1', { status: 'completed' }));
    await stopWorker('#1');
    await settle();
    expect(workers.get().missed['#1']).toBe(true);
    expect(status('#1')).toBe('completed');
    vi.advanceTimersByTime(4000);
    expect(workers.get().missed['#1']).toBeUndefined();
  });
});
