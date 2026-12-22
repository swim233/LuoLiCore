import { describe, expect, it } from 'vitest';
import type { ChatOpenRequest } from '@luoli/ui/chat';
import { lineSourcesOf, viewerSourcesOf } from './open-image';
import type { OpenContext } from './open-image';

const base: OpenContext = {
  rowId: 'm1',
  role: 'user',
  author: { id: '5210819003', name: '小明' },
  fallbackName: '星河',
  withAvatar: true,
  avatarSrc: '/api/files/av.jpg',
  at: 1_700_000_000_000,
  text: '  看这张  ',
  assistantName: '洛璃',
};
const req = (images: ChatOpenRequest['images']): ChatOpenRequest => ({
  images,
  index: 0,
  thumb: () => null,
});

describe('点开的图交给看图层前补上的东西', () => {
  it('群友发的图：名字带颜色和头像，文字去掉首尾空白，下载地址用文件存储的名字', () => {
    const [s] = viewerSourcesOf(
      req([{ src: '/api/files/aaa.jpg', width: 1280, height: 960 }]),
      base,
    );
    expect(s.name).toBe('aaa.jpg');
    expect(s.image.key).toBe('m1:0');
    expect(s.image.who?.name).toBe('小明');
    expect(s.image.who?.avatar).toMatchObject({ src: '/api/files/av.jpg' });
    expect(s.image.text).toBe('看这张');
    expect(s.image.download).toBe('/api/files/aaa.jpg?download=aaa.jpg');
    expect(s.image.at).toBe(base.at);
  });

  it('没有头像的平台（网页）不带头像；发言人没有名字用网页的名字；没有文字就不出', () => {
    const [s] = viewerSourcesOf(req([{ src: '/api/files/aaa.jpg' }]), {
      ...base,
      author: undefined,
      withAvatar: false,
      text: '   ',
    });
    expect(s.image.who?.name).toBe('星河');
    expect(s.image.who?.avatar).toBeUndefined();
    expect(s.image.text).toBeUndefined();
  });

  it('工具结果里的图写「她的名字 · 工具的显示名」，没有头像', () => {
    const [s] = viewerSourcesOf(req([{ src: '/api/files/bbb.png', tool: '抓取网页' }]), {
      ...base,
      role: 'assistant',
      author: undefined,
      text: '页面里有一张图',
    });
    expect(s.image.who).toEqual({ name: '洛璃 · 抓取网页', color: 'var(--ll-star)' });
    expect(s.image.text).toBe('页面里有一张图');
  });

  it('她发出的文件：名字是她的，说明文字取文件块的，下载地址用库给的（发送时的文件名）', () => {
    const [s] = viewerSourcesOf(
      req([
        {
          src: '/api/files/ccc.jpg',
          name: '日落.jpg',
          download: '/api/files/ccc.jpg?download=%E6%97%A5%E8%90%BD.jpg',
          caption: '傍晚拍的',
        },
      ]),
      { ...base, role: 'assistant', author: undefined, text: '给你发了照片' },
    );
    expect(s.image.who?.name).toBe('洛璃');
    expect(s.image.who?.avatar).toBeUndefined();
    expect(s.image.text).toBe('傍晚拍的');
    expect(s.image.download).toContain('download=%E6%97%A5');
  });

  it('一组里每张一个键；不是文件存储的图没有名字、没有下载钮', () => {
    const list = viewerSourcesOf(
      req([{ src: '/api/files/a.jpg' }, { src: 'data:image/svg+xml;utf8,x' }]),
      base,
    );
    expect(list.map((s) => s.image.key)).toEqual(['m1:0', 'm1:1']);
    expect(list[1].name).toBeNull();
    expect(list[1].image.download).toBeUndefined();
  });
});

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
  it('工具行：写她的名字加工具的显示名，没有头像、没有文字', () => {
    const [s] = lineSourcesOf({ ...line, kind: 'tool', toolName: '抓取网页', text: '别的' }, who);
    expect(s.image.who).toEqual({ name: '洛璃 · 抓取网页', color: 'var(--ll-star)' });
    expect(s.image.text).toBeUndefined();
    expect(s.image.download).toBeDefined();
  });
  it('没有文字、平台没有头像', () => {
    const [s] = lineSourcesOf(
      { ...line, kind: 'user', uid: null, text: '' },
      { ...who, withAvatar: false },
    );
    expect(s.image.who?.name).toBe('星河');
    expect(s.image.who?.avatar).toBeUndefined();
    expect(s.image.text).toBeUndefined();
  });
});
