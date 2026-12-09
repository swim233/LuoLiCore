import { describe, expect, it } from 'vitest';
import { avatarOf, withAvatarEvent } from './avatars-rules';
import type { AvatarMap } from './avatars-rules';

/* 头像的纯逻辑：按平台和 id 找、按 avatar 事件改 */

const map: AvatarMap = {
  telegram: { '5210819003': '/api/files/a.jpg', '-1001288361001': '/api/files/g.jpg' },
};

describe('avatarOf：按平台和平台里的 id 找', () => {
  it('找得到的给地址；平台不对、id 不对、没给 id 都是 undefined（用首字）', () => {
    expect(avatarOf(map, 'telegram', '5210819003')).toBe('/api/files/a.jpg');
    expect(avatarOf(map, 'telegram', '-1001288361001')).toBe('/api/files/g.jpg');
    expect(avatarOf(map, 'web', '5210819003')).toBeUndefined();
    expect(avatarOf(map, 'telegram', '1')).toBeUndefined();
    expect(avatarOf(map, 'telegram', '')).toBeUndefined();
    expect(avatarOf(map, 'telegram', undefined)).toBeUndefined();
    expect(avatarOf(map, undefined, '5210819003')).toBeUndefined();
  });
});

describe('withAvatarEvent：按 avatar 事件改', () => {
  it('有 src：有了、换了；没动原来的那一份', () => {
    const added = withAvatarEvent(map, { platform: 'telegram', id: '77', src: '/api/files/n.jpg' });
    expect(avatarOf(added, 'telegram', '77')).toBe('/api/files/n.jpg');
    expect(avatarOf(added, 'telegram', '5210819003')).toBe('/api/files/a.jpg');
    const changed = withAvatarEvent(added, {
      platform: 'telegram',
      id: '77',
      src: '/api/files/m.jpg',
    });
    expect(avatarOf(changed, 'telegram', '77')).toBe('/api/files/m.jpg');
    expect(avatarOf(map, 'telegram', '77')).toBeUndefined();
  });
  it('没有 src：没了；别人的不动', () => {
    const gone = withAvatarEvent(map, { platform: 'telegram', id: '5210819003' });
    expect(avatarOf(gone, 'telegram', '5210819003')).toBeUndefined();
    expect(avatarOf(gone, 'telegram', '-1001288361001')).toBe('/api/files/g.jpg');
  });
  it('平台的头像都没了，那个平台也去掉；本来就没有的事件什么都不变（同一份）', () => {
    const one: AvatarMap = { telegram: { '1': '/api/files/x.jpg' } };
    expect(withAvatarEvent(one, { platform: 'telegram', id: '1' })).toEqual({});
    expect(withAvatarEvent(map, { platform: 'telegram', id: '999' })).toBe(map);
    expect(
      withAvatarEvent(map, { platform: 'telegram', id: '5210819003', src: '/api/files/a.jpg' }),
    ).toBe(map);
  });
});
