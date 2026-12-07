import { describe, expect, it } from 'vitest';
import { albumRows, extOf, fitBox, fmtDur, glyphOf, rowHeight, toneOf } from './file-rules';
import type { ChatFileKind } from './types';

const file = (kind: ChatFileKind, name: string) => ({ kind, name });

describe('时长的写法', () => {
  it('一小时以内写「分:秒」，秒补零', () => {
    expect(fmtDur(0)).toBe('0:00');
    expect(fmtDur(8000)).toBe('0:08');
    expect(fmtDur(5520)).toBe('0:06');
    expect(fmtDur(205_000)).toBe('3:25');
    expect(fmtDur(3_599_000)).toBe('59:59');
  });
  it('一小时以上写「时:分:秒」', () => {
    expect(fmtDur(3_600_000)).toBe('1:00:00');
    expect(fmtDur(3_723_000)).toBe('1:02:03');
  });
  it('负数、不是有限的数按 0', () => {
    expect(fmtDur(-5)).toBe('0:00');
    expect(fmtDur(Number.NaN)).toBe('0:00');
    expect(fmtDur(Number.POSITIVE_INFINITY)).toBe('0:00');
  });
});

describe('扩展名', () => {
  it('取最后一个点后面的，转小写；没有就是空', () => {
    expect(extOf('报告.PDF')).toBe('pdf');
    expect(extOf('a.tar.gz')).toBe('gz');
    expect(extOf('README')).toBe('');
    expect(extOf('点结尾.')).toBe('');
  });
});

describe('文件的图标和颜色', () => {
  it('图片、动图用图片的，视频、音频、压缩包各用自己的，不看扩展名', () => {
    expect(glyphOf(file('image', 'a.jpg'))).toBe('image');
    expect(glyphOf(file('animation', 'a.gif'))).toBe('image');
    expect(glyphOf(file('video', 'a.mp4'))).toBe('film');
    expect(glyphOf(file('audio', 'a.mp3'))).toBe('music');
    expect(glyphOf(file('archive', 'a.zip'))).toBe('archive');
    expect(toneOf(file('animation', 'a.gif'))).toBe('image');
    expect(toneOf(file('video', 'a.mp4'))).toBe('video');
    expect(toneOf(file('audio', 'a.mp3'))).toBe('audio');
    expect(toneOf(file('archive', 'a.zip'))).toBe('zip');
  });
  it('文档按扩展名选图标：表格、代码、文本，认不出的是空白的纸', () => {
    expect(glyphOf(file('document', '预算.xlsx'))).toBe('sheet');
    expect(glyphOf(file('document', '数据.CSV'))).toBe('sheet');
    expect(glyphOf(file('document', '配置.json'))).toBe('code');
    expect(glyphOf(file('document', 'index.html'))).toBe('code');
    expect(glyphOf(file('document', '说明书.pdf'))).toBe('text');
    expect(glyphOf(file('document', '方案.md'))).toBe('text');
    expect(glyphOf(file('document', '汇报.pptx'))).toBe('file');
    expect(glyphOf(file('document', '没有扩展名'))).toBe('file');
  });
  it('文档按扩展名选颜色：PDF、Word、表格、幻灯片，其余是文本的颜色', () => {
    expect(toneOf(file('document', 'a.pdf'))).toBe('pdf');
    expect(toneOf(file('document', 'a.docx'))).toBe('word');
    expect(toneOf(file('document', 'a.odt'))).toBe('word');
    expect(toneOf(file('document', 'a.xls'))).toBe('sheet');
    expect(toneOf(file('document', 'a.csv'))).toBe('sheet');
    expect(toneOf(file('document', 'a.pptx'))).toBe('slide');
    expect(toneOf(file('document', 'a.md'))).toBe('text');
    expect(toneOf(file('document', 'a'))).toBe('text');
  });
});

describe('相册的排法', () => {
  it('每行几格按张数定，一行 6 份宽、每格占的份数要能整除', () => {
    expect(albumRows(1)).toEqual([1]);
    expect(albumRows(2)).toEqual([2]);
    expect(albumRows(3)).toEqual([1, 2]);
    expect(albumRows(5)).toEqual([2, 3]);
    expect(albumRows(7)).toEqual([1, 3, 3]);
    expect(albumRows(10)).toEqual([1, 3, 3, 3]);
    for (let n = 1; n <= 10; n++) {
      const rows = albumRows(n);
      expect(rows.reduce((a, b) => a + b, 0)).toBe(n);
      for (const k of rows) expect(6 % k).toBe(0);
    }
  });
  it('超过 10 张每行三格，没有张数时没有行', () => {
    expect(albumRows(11)).toEqual([3, 3, 3, 3]);
    expect(albumRows(0)).toEqual([]);
  });
  it('每行的高度：格子越多越矮', () => {
    expect(rowHeight(1)).toBeGreaterThan(rowHeight(2));
    expect(rowHeight(2)).toBeGreaterThan(rowHeight(3));
  });
});

describe('放进方框里', () => {
  it('宽高已知时按原来的比例，只缩小不放大', () => {
    expect(fitBox(640, 360, 300, [16, 9])).toEqual({ width: 300, height: 169 });
    expect(fitBox(100, 50, 300, [16, 9])).toEqual({ width: 100, height: 50 });
    expect(fitBox(720, 1280, 300, [16, 9])).toEqual({ width: 169, height: 300 });
  });
  it('宽高不知道时按默认的比例放到刚好填满方框', () => {
    expect(fitBox(undefined, undefined, 300, [16, 9])).toEqual({ width: 300, height: 169 });
    expect(fitBox(0, 0, 160, [4, 3])).toEqual({ width: 160, height: 120 });
    expect(fitBox(640, undefined, 300, [9, 16])).toEqual({ width: 169, height: 300 });
  });
});
