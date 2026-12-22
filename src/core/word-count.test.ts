import { describe, expect, it } from 'vitest';
import { firstWords, wordCount } from './word-count.js';

// 照模型的数法数字：汉字、假名、韩文音节、中文标点各一个，连着的别的字符每 10 个一个，空白不算

const url = 'https://vite.dev/blog/announcing-vite8';

describe('wordCount', () => {
  it.each([
    ['', 0],
    [' \n\t　', 0],
    ['甲乙丙', 3],
    ['Vite 8 ships with Rolldown', 5],
    ['0123456789', 1],
    ['0123456789a', 2],
    ["don't don’t", 2],
    ['用Vite8构建', 4],
    [url, 4],
    ['x'.repeat(20_001), 2001],
  ])('%j 算 %i 个', (text, words) => {
    expect(wordCount(text)).toBe(words);
  });

  it('纯中文和字符数一样：各种标点都算，连着的也各算各的；生僻字算一个', () => {
    const text = '“好”“坏”——他说：‘等等……’，《书》（见【注】）、「甲」；𠮷！？';
    expect(wordCount(text)).toBe([...text].length);
  });
});

describe('日文、韩文', () => {
  it.each([
    ['ひらがなとカタカナ', 9],
    ['サーバーの設定', 7],
    ['ｻｰﾊﾞｰ', 5],
    ['안녕하세요 세계', 7],
    ['Viteのビルド', 5],
  ])('%s：一个假名、一个音节算一个字，共 %i 个', (text, words) => {
    expect(wordCount(text)).toBe(words);
  });

  it('截断时和汉字一样，能从中间断开', () => {
    expect(firstWords('サーバーの設定を変更する', 5)).toBe('サーバーの');
    expect(firstWords('ｻｰﾊﾞｰ', 2)).toBe('ｻｰ');
    expect(firstWords('안녕하세요 세계', 6)).toBe('안녕하세요 세');
  });
});

describe('firstWords', () => {
  it('没超过时是原文；超过时留前几个字，末尾的空白去掉；生僻字不会切成两半', () => {
    expect(firstWords('甲乙 丙', 3)).toBe('甲乙 丙');
    expect(firstWords('甲乙 丙', 2)).toBe('甲乙');
    expect(firstWords('𠮷𠮷𠮷', 2)).toBe('𠮷𠮷');
  });

  it('放不下的一个词、一个网址整个不要，不从中间切开', () => {
    expect(firstWords('甲 configuration 乙', 2)).toBe('甲');
    expect(firstWords(`来源：${url}`, 5)).toBe('来源：');
    expect(firstWords(`来源：${url}`, 7)).toBe(`来源：${url}`);
    expect(firstWords(`[来源](${url})。完`, 5)).toBe('[来源');
  });

  it('网址里有没转义的汉字：切在它中间时退到网址前面', () => {
    const wiki = '见 https://zh.wikipedia.org/wiki/向量数据库。完';
    expect(firstWords(wiki, 6)).toBe('见');
    expect(firstWords(wiki, 9)).toBe('见 https://zh.wikipedia.org/wiki/向量数据库');
  });

  it('一串自己就超过上限：从中间切；里面有网址时切在两个网址之间；整段就是一个网址时照切', () => {
    expect(firstWords(`甲${'x'.repeat(100)}`, 4)).toBe(`甲${'x'.repeat(30)}`);
    expect(firstWords(`甲${`${url},`.repeat(10)}`, 9)).toBe(`甲${`${url},`.repeat(2)}`);
    expect(firstWords(`${url}/${'x'.repeat(100)}`, 2)).toBe(url.slice(0, 20));
  });
});
