import { describe, expect, it } from 'vitest';
import { dispositionFileName, sanitizeFileName, withExtension } from './file-name.js';

const length = (text: string) => [...text].length;

describe('整理文件名', () => {
  it('去掉控制字符和改变文字方向的字符', () => {
    expect(sanitizeFileName('a\nb\u0000c\u007f\u0085.txt')).toBe('abc.txt');
    expect(sanitizeFileName('报告\tv2.pdf')).toBe('报告v2.pdf');
    // 「gpj.exe」在 RLO 后面显示成「exe.jpg」
    expect(sanitizeFileName('photo\u202egpj.exe')).toBe('photogpj.exe');
    expect(sanitizeFileName('a\u200e\u2066b.md')).toBe('ab.md');
  });

  it('最长 100 个字（按码点数）：超出时保留扩展名、截前面的部分', () => {
    const long = `${'字'.repeat(150)}.pdf`;
    const cut = sanitizeFileName(long)!;
    expect(length(cut)).toBe(100);
    expect(cut).toBe(`${'字'.repeat(96)}.pdf`);
    // 表情是两个 UTF-16 码元，算一个字，不切开
    const emoji = sanitizeFileName(`${'😀'.repeat(120)}.md`)!;
    expect(length(emoji)).toBe(100);
    expect(emoji.endsWith('😀.md')).toBe(true);
    // 正好 100 个字的照留
    const exact = `${'a'.repeat(96)}.txt`;
    expect(sanitizeFileName(exact)).toBe(exact);
    // 没有扩展名的截前 100 个字
    expect(sanitizeFileName('名'.repeat(130))).toBe('名'.repeat(100));
    // 截完末尾的空白、点去掉
    expect(sanitizeFileName(`${'a'.repeat(94)} .${'b'.repeat(10)}.csv`)).toBe(
      `${'a'.repeat(94)}.csv`,
    );
  });
});

describe('换上扩展名', () => {
  const jpeg = {
    standard: 'jpg',
    accepted: new Set(['jpg', 'jpeg', 'jpe', 'jfif']),
    replaceable: (extension: string) => ['png', 'jpg', 'html', 'pdf'].includes(extension),
  };

  it('是认得的别的扩展名时换掉；没有扩展名、认不得的补上；没有文件名时是 file', () => {
    expect(withExtension('photo.png', jpeg)).toBe('photo.jpg');
    expect(withExtension('index.html', jpeg)).toBe('index.jpg');
    expect(withExtension('photo', jpeg)).toBe('photo.jpg');
    expect(withExtension('version-1.2', jpeg)).toBe('version-1.2.jpg');
    expect(withExtension('report.final', jpeg)).toBe('report.final.jpg');
    expect(withExtension(undefined, jpeg)).toBe('file.jpg');
  });
});

describe('Content-Disposition 里的文件名', () => {
  it('filename：带引号的、不带引号的；参数名不分大小写；第一段的类型不算', () => {
    expect(dispositionFileName('attachment; filename="report.pdf"')).toBe('report.pdf');
    expect(dispositionFileName('attachment; filename=report.pdf')).toBe('report.pdf');
    expect(dispositionFileName('inline; FileName="a b.png"; size=12')).toBe('a b.png');
    expect(dispositionFileName('filename="only.zip"')).toBe('only.zip');
  });

  it('filename* 优先（RFC 5987）：UTF-8、ISO-8859-1', () => {
    expect(
      dispositionFileName(
        `attachment; filename="fallback.pdf"; filename*=UTF-8''%E6%96%B9%E6%A1%88.pdf`,
      ),
    ).toBe('方案.pdf');
    expect(dispositionFileName(`attachment; filename*=utf-8'zh'%E6%96%B9.md`)).toBe('方.md');
    expect(dispositionFileName(`attachment; filename*=iso-8859-1'en'%A3%20rates.pdf`)).toBe(
      '£ rates.pdf',
    );
    // 不规范地加了引号
    expect(dispositionFileName(`attachment; filename*="UTF-8''a%20b.txt"`)).toBe('a b.txt');
  });
});
