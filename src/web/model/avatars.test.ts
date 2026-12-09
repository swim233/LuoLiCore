import { beforeEach, describe, expect, it } from 'vitest';
import type { AvatarsResponse } from '../../server/types';
import type { Api } from './api';
import { applyAvatarEvent, avatars, loadAvatars } from './avatars';
import { avatarOf } from './avatars-rules';
import { bindApi } from './sync';

/* 头像的数据层：连上（含重连）以后取一次、取失败不报错也不丢已有的、事件改那一份、取的期间到的事件比取回来的新 */

let pending: { ok(r: AvatarsResponse): void; fail(): void }[] = [];
const fake = {
  avatars: () =>
    new Promise<AvatarsResponse>((ok, rej) => {
      pending.push({ ok, fail: () => rej(new Error('断了')) });
    }),
} as unknown as Api;
const tick = () => new Promise<void>((res) => setTimeout(res, 0));
const got = (platform: string, id: string) => avatarOf(avatars.get().map, platform, id);

beforeEach(() => {
  pending = [];
  bindApi(fake);
  avatars.set({ map: {} });
});

describe('loadAvatars', () => {
  it('取到的放进去；重连后再取，换成新的一份', async () => {
    const p = loadAvatars();
    pending[0].ok({ avatars: { telegram: { '1': '/api/files/a.jpg' } } });
    await p;
    expect(got('telegram', '1')).toBe('/api/files/a.jpg');
    const q = loadAvatars();
    pending[1].ok({ avatars: { telegram: { '2': '/api/files/b.jpg' } } });
    await q;
    expect(got('telegram', '1')).toBeUndefined();
    expect(got('telegram', '2')).toBe('/api/files/b.jpg');
  });

  it('取失败不报错、不重试，已经取到的留着（这期间用首字的是本来就没有的）', async () => {
    const p = loadAvatars();
    pending[0].ok({ avatars: { telegram: { '1': '/api/files/a.jpg' } } });
    await p;
    const q = loadAvatars();
    pending[1].fail();
    await expect(q).resolves.toBeUndefined();
    await tick();
    expect(pending).toHaveLength(2);
    expect(got('telegram', '1')).toBe('/api/files/a.jpg');
  });

  it('取的期间到的事件比取回来的新：取回来以后接着按顺序放', async () => {
    const p = loadAvatars();
    applyAvatarEvent({ platform: 'telegram', id: '1', src: '/api/files/new.jpg' });
    applyAvatarEvent({ platform: 'telegram', id: '2' });
    pending[0].ok({
      avatars: { telegram: { '1': '/api/files/old.jpg', '2': '/api/files/two.jpg' } },
    });
    await p;
    expect(got('telegram', '1')).toBe('/api/files/new.jpg');
    expect(got('telegram', '2')).toBeUndefined();
  });

  it('连着取两次只认后一次发出的', async () => {
    const p = loadAvatars();
    const q = loadAvatars();
    pending[1].ok({ avatars: { telegram: { '2': '/api/files/b.jpg' } } });
    await q;
    pending[0].ok({ avatars: { telegram: { '1': '/api/files/a.jpg' } } });
    await p;
    expect(got('telegram', '2')).toBe('/api/files/b.jpg');
    expect(got('telegram', '1')).toBeUndefined();
  });
});

describe('applyAvatarEvent', () => {
  it('有 src 是有了或换了，没有 src 是没了', () => {
    applyAvatarEvent({ platform: 'telegram', id: '1', src: '/api/files/a.jpg' });
    expect(got('telegram', '1')).toBe('/api/files/a.jpg');
    applyAvatarEvent({ platform: 'telegram', id: '1', src: '/api/files/b.jpg' });
    expect(got('telegram', '1')).toBe('/api/files/b.jpg');
    applyAvatarEvent({ platform: 'telegram', id: '1' });
    expect(got('telegram', '1')).toBeUndefined();
  });
});
