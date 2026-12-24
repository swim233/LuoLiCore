import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { imageBytes } from './fake-api.js';
import {
  load,
  loadReceived,
  type DownloadHealth,
  type FailureReport,
  type ImageRef,
  type Loader,
  type MotionFailure,
} from './images.js';

// 记下消息之前的下载：什么时候再试、什么时候收尾。时钟是假的，从 0 数起

/** 一次下载：马上失败，卡住（直到被中止），或者过这么久（毫秒）下完 */
type Turn = 'fail' | 'hang' | number;

const photo: ImageRef = {
  kind: 'photo',
  fileId: 'p',
  mediaType: 'image/jpeg',
  size: 64,
  fallback: '[图片无法读取]',
};
const sticker: ImageRef = {
  kind: 'sticker',
  fileId: 'thumb',
  uniqueId: 'thumb-u',
  fallback: '[贴纸 😂]',
  emoji: '😂',
  motion: { fileId: 'tgs', uniqueId: 'tgs-u', mediaType: 'application/x-tgsticker', size: 9 },
};
const contents: Record<string, Uint8Array> = {
  p: imageBytes('image/jpeg', 'p'),
  thumb: imageBytes('image/webp', 'thumb'),
  tgs: imageBytes('application/x-tgsticker', 'tgs'),
};

function setup(turns: Record<string, Turn[]>, more: Partial<Loader> = {}) {
  const started: Array<[file: string, at: number]> = [];
  const failures: FailureReport[] = [];
  const aborted: Array<[file: string, at: number]> = [];
  const motionFailures: MotionFailure[] = [];
  const loader: Loader = {
    download: async (fileId, signal) => {
      started.push([fileId, Date.now()]);
      const turn = turns[fileId]?.shift() ?? 0;
      if (turn === 'fail') throw new Error('连不上');
      await new Promise<void>((resolve, reject) => {
        if (turn !== 'hang') setTimeout(resolve, turn);
        signal.addEventListener('abort', () => {
          aborted.push([fileId, Date.now()]);
          reject(signal.reason);
        });
      });
      return contents[fileId]!;
    },
    onDownloadFailed: (_, failure) => failures.push(failure),
    onImageRejected: () => {},
    onMotionFailed: (failure) => motionFailures.push(failure),
    ...more,
  };
  return { loader, started, aborted, failures, motionFailures };
}

/** 做完时的结果和时刻 */
async function finished<T>(work: Promise<T>): Promise<{ result: T; at: number }> {
  let at = 0;
  const done = work.then((result) => {
    at = Date.now();
    return result;
  });
  await vi.advanceTimersByTimeAsync(60_000);
  return { result: await done, at };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('记下消息之前的下载', () => {
  const later = { late: true };

  it('失败了隔 1、2、4 秒再试，再下一次到不了 15 秒之内就马上收尾，给出下次什么时候试', async () => {
    const { loader, started, failures } = setup({ p: Array(9).fill('fail') });
    const { result, at } = await finished(load(photo, loader, later));

    expect(started.map(([, time]) => time)).toEqual([0, 1000, 3000, 7000]);
    expect(at).toBe(7000);
    expect(result).toEqual({
      placeholder: '[图片下载失败]',
      attempts: { failures: 4, firstFailedAt: 0, nextAt: 15_000 },
    });
    expect(failures).toEqual([{ reason: 'network', attempts: 4, retrying: true }]);
  });

  it('卡住的一次最多 8 秒，整个最多 15 秒；中途好了就收下，不报告', async () => {
    const stuck = setup({ p: ['hang', 'hang', 'hang'] });
    const { result, at } = await finished(load(photo, stuck.loader, later));
    expect(stuck.started.map(([, time]) => time)).toEqual([0, 9000]);
    expect(at).toBe(15_000);
    expect(result).toMatchObject({
      attempts: { failures: 2, firstFailedAt: 8000, nextAt: 17_000 },
    });
    expect(stuck.failures).toEqual([{ reason: 'timeout', attempts: 2, retrying: true }]);

    vi.setSystemTime(0);
    const recovered = setup({ p: ['hang', 'fail', 100] });
    const { result: loaded, at: loadedAt } = await finished(load(photo, recovered.loader, later));
    expect(loaded).toEqual({ data: contents.p, mediaType: 'image/jpeg' });
    expect(loadedAt).toBe(11_100);
    expect(recovered.failures).toEqual([]);
  });

  it('until 更早时在那时收尾；已经过了的不下载', async () => {
    const stuck = setup({ p: ['hang'] }, { until: 5000 });
    expect((await finished(load(photo, stuck.loader, later))).at).toBe(5000);
    vi.setSystemTime(0);
    const failing = setup({ p: ['fail', 'fail', 'fail'] }, { until: 5000 });
    expect((await finished(load(photo, failing.loader, later))).at).toBe(3000);
    vi.setSystemTime(6000);
    const health: DownloadHealth = {};
    const late = setup({}, { until: 5000, health });
    expect((await finished(load(photo, late.loader, { late: false }))).at).toBe(6000);
    expect(late.started).toEqual([]);
    expect(late.failures).toEqual([{ reason: 'timeout', attempts: 0, retrying: false }]);
    // 没有下载过，说明不了网络
    expect(health).toEqual({});
  });

  it('动态贴纸的缩略图和原文件各算各的：原文件一直不成时图照收，带着它下次什么时候试', async () => {
    const { loader, started, motionFailures } = setup({
      thumb: ['fail', 50],
      tgs: Array(9).fill('fail'),
    });
    const { result, at } = await finished(loadReceived(sticker, loader));
    const triedAt = (id: string) => started.flatMap(([file, time]) => (file === id ? [time] : []));
    expect(triedAt('thumb')).toEqual([0, 1000]);
    expect(triedAt('tgs')).toEqual([0, 1000, 3000, 7000]);
    expect(at).toBe(7000);
    expect(result).toEqual({
      image: { data: contents.thumb, mediaType: 'image/webp', sticker: { emoji: '😂' } },
      motionAttempts: { failures: 4, firstFailedAt: 0, nextAt: 15_000 },
    });
    expect(motionFailures).toEqual([{ reason: 'network', attempts: 4, retrying: true, size: 9 }]);
  });

  it('动态贴纸的缩略图没拿到：马上收尾，还在下载的原文件停掉，不报告它', async () => {
    const { loader, aborted, motionFailures } = setup({
      thumb: Array(9).fill('fail'),
      tgs: ['hang'],
    });
    const { result, at } = await finished(loadReceived(sticker, loader));
    expect(at).toBe(7000);
    expect(aborted).toEqual([['tgs', 7000]]);
    expect(result).toEqual({
      image: { placeholder: '[贴纸 😂]', attempts: expect.objectContaining({ failures: 4 }) },
    });
    expect(motionFailures).toEqual([]);
  });

  it('刚有文件没拿到的 30 秒里，再开始的都只等 3 秒；同时开始的不受影响；拿到一个就恢复，存过的贴纸不算拿到', async () => {
    const health: DownloadHealth = {};
    const { loader } = setup(
      { p: Array(99).fill('hang') },
      { health, stored: async (id) => (id === 'thumb-u' ? contents.thumb : undefined) },
    );
    /** 从 start 开始下载，过了多久收尾 */
    const took = async (start: number, image = photo) => {
      vi.setSystemTime(start);
      return (await finished(load(image, loader, later))).at - start;
    };
    const together = await finished(
      Promise.all([load(photo, loader, later), load(photo, loader, later)]),
    );
    expect(together.at).toBe(15_000);

    expect(await took(16_000)).toBe(3000);
    expect(await took(19_000 + 29_999)).toBe(3000);
    expect(await took(51_999 + 30_000)).toBe(15_000);
    // 不下载、从文件存储取的贴纸说明不了网络
    expect(await took(100_000, sticker)).toBe(0);
    expect(await took(100_000)).toBe(3000);
    expect(await took(110_000, { ...sticker, uniqueId: 'other' })).toBe(0);
    expect(await took(110_000)).toBe(15_000);
  });

  it('存过的贴纸不下载；没有的那一个照常下载', async () => {
    const { loader, started } = setup(
      {},
      { stored: async (id) => (id === 'thumb-u' ? contents.thumb : undefined) },
    );
    const { result } = await finished(loadReceived(sticker, loader));
    expect(started.map(([file]) => file)).toEqual(['tgs']);
    expect(result.image).toMatchObject({
      data: contents.thumb,
      sticker: { motion: { data: contents.tgs } },
    });
  });
});
