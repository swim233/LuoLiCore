import { describe, expect, it } from 'vitest';
import { lineSourcesOf } from './open-image';

describe('「此刻」终端的一行变成看图层的一组', () => {
  const who = {
    fallbackName: '星河',
    withAvatar: true,
    avatarSrc: '/api/files/av.jpg',
    assistantName: '洛璃',
  };
  const images = [{ src: '/api/files/a.jpg', width: 10, height: 8 }, { src: '/api/files/b.jpg' }];
  const line = { id: 'l1', at: 1_700_000_000_000, images };

  it('群友的一条消息：这一行的图是一组，带名字、头像、时间、文字', () => {
    const list = lineSourcesOf(
      { ...line, kind: 'user', name: '小明', uid: '5210819003', text: '看这张' },
      who,
    );
    expect(list.map((s) => s.name)).toEqual(['a.jpg', 'b.jpg']);
    expect(list[0].image.who?.name).toBe('小明');
    expect(list[0].image.who?.avatar).toMatchObject({ src: '/api/files/av.jpg' });
    expect(list[0].image.at).toBe(line.at);
    expect(list[0].image.text).toBe('看这张');
  });
});
