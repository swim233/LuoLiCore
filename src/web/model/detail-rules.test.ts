import { describe, expect, it } from 'vitest';
import {
  downloadUrl,
  fileNameOfSrc,
  formatBytes,
  groupStats,
  personRows,
  personStats,
  settleDetail,
  settleEntry,
  sizeLine,
  stampOf,
} from './detail-rules';
import { convNameOf, spokenName, tagKindOf } from './conv-kind';
import type { ImageDetail } from '../../server/types';

describe('文件名', () => {
  it('从取文件的地址里取出文件存储的名字，带查询、编码的也认', () => {
    expect(fileNameOfSrc('/api/files/abc123.jpg')).toBe('abc123.jpg');
    expect(fileNameOfSrc('/api/files/abc123.jpg?download=a.jpg')).toBe('abc123.jpg');
    expect(fileNameOfSrc('/api/files/a%20b.png')).toBe('a b.png');
  });
  it('不是取文件的地址时没有名字', () => {
    expect(fileNameOfSrc('data:image/svg+xml;utf8,%3Csvg')).toBeNull();
    expect(fileNameOfSrc('https://example.com/api/files/x.jpg')).toBeNull();
    expect(fileNameOfSrc('/api/files/')).toBeNull();
  });
  it('下载原图的地址带编码后的文件名，没有文件名就用文件存储的名字', () => {
    expect(downloadUrl('abc.jpg', '日落 1.jpg')).toBe(
      '/api/files/abc.jpg?download=%E6%97%A5%E8%90%BD%201.jpg',
    );
    expect(downloadUrl('abc.jpg')).toBe('/api/files/abc.jpg?download=abc.jpg');
  });
});

describe('大小的写法', () => {
  it('不到 1 KB 写字节', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(860)).toBe('860 B');
    expect(formatBytes(1023)).toBe('1023 B');
  });
  it('KB：不到 10 KB 一位小数，去掉末尾的 .0；否则取整', () => {
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(3.2 * 1024)).toBe('3.2 KB');
    expect(formatBytes(3072)).toBe('3 KB');
    expect(formatBytes(245 * 1024)).toBe('245 KB');
    expect(formatBytes(245.4 * 1024)).toBe('245 KB');
  });
  it('MB 一位小数；四舍五入进到下一档时照下一档写', () => {
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
    expect(formatBytes(2.4 * 1024 * 1024)).toBe('2.4 MB');
    expect(formatBytes(12.44 * 1024 * 1024)).toBe('12.4 MB');
    expect(formatBytes(1023.6 * 1024)).toBe('1 MB');
    expect(formatBytes(9.96 * 1024)).toBe('10 KB');
  });
  it('尺寸和大小一行：都有、只有尺寸、只有大小、都没有', () => {
    expect(sizeLine(1280, 960, 245 * 1024)).toBe('1280 × 960 · 245 KB');
    expect(sizeLine(1280, 960)).toBe('1280 × 960');
    expect(sizeLine(undefined, undefined, 2048)).toBe('2 KB');
    expect(sizeLine(1280, undefined, 2048)).toBe('2 KB');
    expect(sizeLine()).toBeUndefined();
  });
});

describe('资料卡里的字', () => {
  const NOW = new Date(2026, 11, 18, 20, 0).getTime();
  const at = (y: number, mo: number, d: number, h: number, mi: number) =>
    new Date(y, mo - 1, d, h, mi).toISOString();

  it('时刻：今天写「今天 19:24」，昨天、更早、跨年的照带钟点的写法', () => {
    expect(stampOf(at(2026, 12, 18, 19, 24), NOW)).toBe('今天 19:24');
    expect(stampOf(at(2026, 12, 17, 21, 5), NOW)).toBe('昨天 21:05');
    expect(stampOf(at(2026, 12, 6, 16, 48), NOW)).toBe('12-06 16:48');
    expect(stampOf(at(2025, 11, 2, 20, 13), NOW)).toBe('2025-11-02 20:13');
    expect(stampOf('不是时间', NOW)).toBe('');
  });

  it('人的几行：有用户名时用户名在前、各带复制钮；没有用户名就只有 ID', () => {
    expect(personRows('5210819003', '@xiaoming')).toEqual([
      { value: '@xiaoming', mono: true, copy: { text: '@xiaoming', label: '复制用户名' } },
      {
        name: 'ID',
        value: '5210819003',
        mono: true,
        copy: { text: '5210819003', label: '复制 ID' },
      },
    ]);
    expect(personRows('5210819003').map((r) => r.name ?? r.value)).toEqual(['ID']);
    expect(personRows(undefined, '@xiaoming').map((r) => r.value)).toEqual(['@xiaoming']);
  });

  it('人的统计：说过话三行（数字带千分位）、没说过话一句', () => {
    expect(
      personStats(
        { messages: 1284, firstAt: at(2025, 11, 2, 20, 13), lastAt: at(2026, 12, 18, 19, 24) },
        NOW,
      ),
    ).toEqual(['此会话中 1,284 条消息', '首次发言 2025-11-02 20:13', '最近发言 今天 19:24']);
    expect(personStats({ messages: 0 }, NOW)).toEqual(['在此会话中尚未发言']);
    expect(personStats({ messages: 3, lastAt: at(2026, 12, 18, 9, 0) }, NOW)).toEqual([
      '此会话中 3 条消息',
      '最近发言 今天 09:00',
    ]);
  });

  it('群的统计：消息数加人数，最早的一条没有时不写', () => {
    expect(
      groupStats({ messages: 9092, speakers: 37, firstAt: at(2026, 12, 2, 8, 41) }, NOW),
    ).toEqual(['此群中 9,092 条消息 · 37 人发言', '最早的消息 12-02 08:41']);
    expect(groupStats({ messages: 0, speakers: 0 }, NOW)).toEqual(['此群中 0 条消息 · 0 人发言']);
  });
});

describe('详情和描述事件合在一起', () => {
  const got: ImageDetail = {
    bytes: 2048,
    width: 640,
    height: 480,
    description: { state: 'pending' },
  };

  it('没有收到过事件：取回来的原样', () => {
    expect(settleDetail(got)).toBe(got);
  });

  it('事件带着描述：用事件的，大小和宽高不动', () => {
    const description = { state: 'done' as const, text: '一只猫' };
    expect(settleDetail(got, { name: 'a.png', description })).toEqual({
      bytes: 2048,
      width: 640,
      height: 480,
      description,
    });
    expect(
      settleDetail(got, { name: 'a.png', description: { state: 'failed' } }).description,
    ).toEqual({
      state: 'failed',
    });
  });

  it('事件没带描述：就是没有描述，不用取回来的那份（事件比取详情的请求先到也一样）', () => {
    const settled = settleDetail(got, { name: 'a.png' });
    expect(settled).toEqual({ bytes: 2048, width: 640, height: 480 });
    expect('description' in settled).toBe(false);
    // 取回来的那份没有被改
    expect(got.description).toEqual({ state: 'pending' });
  });
});

describe('看图层里一张图的详情状态收到描述事件', () => {
  const got: ImageDetail = {
    bytes: 2048,
    width: 640,
    height: 480,
    description: { state: 'pending' },
  };
  const description = { state: 'done' as const, text: '一只猫' };

  it('取到了的：换上事件的描述，状态不变', () => {
    expect(settleEntry({ state: 'ok', detail: got }, { name: 'a.png', description })).toEqual({
      state: 'ok',
      detail: { bytes: 2048, width: 640, height: 480, description },
    });
  });

  it('取失败的、没有旧详情：也补上描述，大小记 0（看图层按没有大小处理），状态仍是取失败', () => {
    expect(settleEntry({ state: 'error' }, { name: 'a.png', description })).toEqual({
      state: 'error',
      detail: { bytes: 0, description },
    });
  });

  it('取失败的、有这次打开之前取过的详情：宽高大小留着，描述按事件换', () => {
    expect(settleEntry({ state: 'error', detail: got }, { name: 'a.png', description })).toEqual({
      state: 'error',
      detail: { bytes: 2048, width: 640, height: 480, description },
    });
    const none = settleEntry({ state: 'error', detail: got }, { name: 'a.png' });
    expect(none.detail && 'description' in none.detail).toBe(false);
  });

  it('还在取的：同样按事件换，状态仍是还在取', () => {
    expect(settleEntry({ state: 'loading' }, { name: 'a.png', description })).toEqual({
      state: 'loading',
      detail: { bytes: 0, description },
    });
  });
});

describe('会话的名字和种类标识', () => {
  it('只有私聊去掉「与 … 的私聊」，群名恰好是这个写法的不动', () => {
    expect(convNameOf('与 小雨 的私聊', 'private')).toBe('小雨');
    expect(convNameOf('与 小雨 的私聊', 'group')).toBe('与 小雨 的私聊');
    expect(convNameOf('与 小雨 的私聊', undefined)).toBe('与 小雨 的私聊');
    expect(spokenName('与 小雨 的私聊', 'private')).toBe('小雨，私聊');
  });
  it('种类不知道时不出标识', () => {
    expect(tagKindOf('读书会', undefined)).toBeUndefined();
    expect(spokenName('读书会', undefined)).toBe('读书会');
  });
  it('名字和标识是同一个词时不重复出，别的退回说法照出', () => {
    expect(tagKindOf('私聊', 'private')).toBeUndefined();
    expect(spokenName('群聊', 'group')).toBe('群聊');
    expect(tagKindOf('CLI 会话', 'cli')).toBe('cli');
    expect(spokenName('网页会话', 'web')).toBe('网页会话，网页');
  });
});
