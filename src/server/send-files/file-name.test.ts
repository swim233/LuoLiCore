import { describe, expect, it } from 'vitest';
import {
  dispositionFileName,
  extensionOf,
  sanitizeFileName,
  urlFileName,
  withExtension,
} from './file-name.js';

const length = (text: string) => [...text].length;

describe('整理文件名', () => {
  it('去掉路径：最后一个 / 或 \\ 之前的部分', () => {
    expect(sanitizeFileName('a/b/c.pdf')).toBe('c.pdf');
    expect(sanitizeFileName('..\\..\\windows\\方案.md')).toBe('方案.md');
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('mixed\\path/x.txt')).toBe('x.txt');
    expect(sanitizeFileName('dir/')).toBeUndefined();
  });

  it('去掉控制字符和改变文字方向的字符', () => {
    expect(sanitizeFileName('a\nb\u0000c\u007f\u0085.txt')).toBe('abc.txt');
    expect(sanitizeFileName('报告\tv2.pdf')).toBe('报告v2.pdf');
    // 「gpj.exe」在 RLO 后面显示成「exe.jpg」
    expect(sanitizeFileName('photo\u202egpj.exe')).toBe('photogpj.exe');
    expect(sanitizeFileName('a\u200e\u2066b.md')).toBe('ab.md');
  });

  it('去掉首尾的空白和点；中间的照留', () => {
    expect(sanitizeFileName('  ..方案 第二版.md..  ')).toBe('方案 第二版.md');
    expect(sanitizeFileName('.bashrc')).toBe('bashrc');
    expect(sanitizeFileName('\u3000名字.txt\u3000')).toBe('名字.txt');
  });

  it('整理完是空的：没有', () => {
    for (const raw of ['', '   ', '...', '/', 'a/', '\u0000\u0001', ' . . ']) {
      expect(sanitizeFileName(raw), JSON.stringify(raw)).toBeUndefined();
    }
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

describe('扩展名', () => {
  it('最后一个点之后，点不在开头，1 到 16 个 ASCII 字母和数字，以字母开头', () => {
    expect(extensionOf('a.pdf')).toBe('pdf');
    expect(extensionOf('Report.PDF')).toBe('PDF');
    expect(extensionOf('archive.tar.gz')).toBe('gz');
    expect(extensionOf('song.mp3')).toBe('mp3');
    expect(extensionOf('a.c')).toBe('c');
    // 全是数字、以数字开头、带别的字符的：没有
    expect(extensionOf('version-1.2')).toBeUndefined();
    expect(extensionOf('backup.001')).toBeUndefined();
    expect(extensionOf('archive.7z')).toBeUndefined();
    expect(extensionOf('方案.最终版')).toBeUndefined();
    expect(extensionOf('main.c++')).toBeUndefined();
    expect(extensionOf('a.tar_gz')).toBeUndefined();
    expect(extensionOf('方案')).toBeUndefined();
    expect(extensionOf('.bashrc')).toBeUndefined();
    expect(extensionOf('a.')).toBeUndefined();
    expect(extensionOf('notes. md')).toBeUndefined();
    expect(extensionOf(`a.${'x'.repeat(16)}`)).toBe('x'.repeat(16));
    expect(extensionOf(`a.${'x'.repeat(17)}`)).toBeUndefined();
  });
});

describe('换上扩展名', () => {
  const jpeg = {
    standard: 'jpg',
    accepted: new Set(['jpg', 'jpeg', 'jpe', 'jfif']),
    replaceable: (extension: string) => ['png', 'jpg', 'html', 'pdf'].includes(extension),
  };

  it('对得上的留着（不分大小写），同一种类型的几个扩展名都算', () => {
    expect(withExtension('photo.jpeg', jpeg)).toBe('photo.jpeg');
    expect(withExtension('photo.JPG', jpeg)).toBe('photo.JPG');
  });

  it('是认得的别的扩展名时换掉；没有扩展名、认不得的补上；没有文件名时是 file', () => {
    expect(withExtension('photo.png', jpeg)).toBe('photo.jpg');
    expect(withExtension('index.html', jpeg)).toBe('index.jpg');
    expect(withExtension('photo', jpeg)).toBe('photo.jpg');
    expect(withExtension('version-1.2', jpeg)).toBe('version-1.2.jpg');
    expect(withExtension('report.final', jpeg)).toBe('report.final.jpg');
    expect(withExtension(undefined, jpeg)).toBe('file.jpg');
  });

  it('补上以后超过 100 个字时照样截短，留着新的扩展名', () => {
    const name = withExtension('名'.repeat(100), jpeg);
    expect(length(name)).toBe(100);
    expect(name).toBe(`${'名'.repeat(96)}.jpg`);
  });
});

describe('Content-Disposition 里的文件名', () => {
  it('filename：带引号的、不带引号的；参数名不分大小写；第一段的类型不算', () => {
    expect(dispositionFileName('attachment; filename="report.pdf"')).toBe('report.pdf');
    expect(dispositionFileName('attachment; filename=report.pdf')).toBe('report.pdf');
    expect(dispositionFileName('inline; FileName="a b.png"; size=12')).toBe('a b.png');
    expect(dispositionFileName('filename="only.zip"')).toBe('only.zip');
  });

  it('带引号的值：反斜杠转义，里面的分号不算分隔', () => {
    expect(dispositionFileName('attachment; filename="a \\"b\\".pdf"')).toBe('a "b".pdf');
    expect(dispositionFileName('attachment; filename="a;b.pdf"; x=1')).toBe('a;b.pdf');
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

  it('filename* 的字符集不认识、%xx 不对、解不开 UTF-8 时退回 filename', () => {
    expect(
      dispositionFileName(`attachment; filename*=GBK''%C4%E3.pdf; filename="fallback.pdf"`),
    ).toBe('fallback.pdf');
    expect(dispositionFileName(`attachment; filename*=UTF-8''%E6%9.pdf; filename="b.pdf"`)).toBe(
      'b.pdf',
    );
    expect(dispositionFileName(`attachment; filename*=UTF-8''%C4%E3.pdf; filename="c.pdf"`)).toBe(
      'c.pdf',
    );
    expect(dispositionFileName(`attachment; filename*=UTF-8''%C4%E3.pdf`)).toBeUndefined();
  });

  it('filename 的不规范写法：直接写的 UTF-8 字节（收到时按 latin1 解成乱码）、%xx 编码', () => {
    const mojibake = Buffer.from('你好.pdf').toString('latin1');
    expect(dispositionFileName(`attachment; filename="${mojibake}"`)).toBe('你好.pdf');
    expect(dispositionFileName('attachment; filename=%E4%BD%A0%E5%A5%BD.pdf')).toBe('你好.pdf');
    // 真的是 latin1 的字、解不开的 %xx 照原样
    expect(dispositionFileName('attachment; filename="café.pdf"')).toBe('café.pdf');
    expect(dispositionFileName('attachment; filename="100%.pdf"')).toBe('100%.pdf');
    expect(dispositionFileName('attachment; filename="%C4%E3.pdf"')).toBe('%C4%E3.pdf');
  });

  it('没有文件名、是空的：没有', () => {
    expect(dispositionFileName(null)).toBeUndefined();
    expect(dispositionFileName('')).toBeUndefined();
    expect(dispositionFileName('inline')).toBeUndefined();
    expect(dispositionFileName('attachment; filename=""')).toBeUndefined();
    expect(dispositionFileName('attachment; name="field"')).toBeUndefined();
  });
});

describe('网址里的文件名', () => {
  it('路径的最后一段，%xx 解开；不看查询串和片段', () => {
    expect(urlFileName('https://example.com/a/b/c%20d.pdf')).toBe('c d.pdf');
    expect(urlFileName('https://example.com/img/%E7%8C%AB.jpg?w=100#x')).toBe('猫.jpg');
    expect(urlFileName('https://example.com/download')).toBe('download');
  });

  it('解不开的 %xx 原样；路径是 / 或以 / 结尾、网址解析不了时没有', () => {
    expect(urlFileName('https://example.com/a%zz.pdf')).toBe('a%zz.pdf');
    expect(urlFileName('https://example.com/')).toBeUndefined();
    expect(urlFileName('https://example.com/dir/')).toBeUndefined();
    expect(urlFileName('不是网址')).toBeUndefined();
  });
});
