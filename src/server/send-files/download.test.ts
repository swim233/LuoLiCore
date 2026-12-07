import { createServer, type AddressInfo } from 'node:net';
import type { ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { Logger } from '../../core/index.js';
import { createRequester, FetchError } from '../../net/index.js';
import {
  closeAll,
  ok,
  onClose,
  onlyLoopback,
  router,
  serve,
  status,
  type Handler,
} from '../../net/test-server.js';
import { downloadReasons, maxFileBytes, normalizeUrl, prepareUrls } from './download.js';
import { bytes, matrices, movieFile, mp4, png, samples, u32, utf8 } from './test-files.js';

afterEach(closeAll);

const mb = 1024 * 1024;

/** 只放行 127.0.0.1 的请求器 */
function requester() {
  const created = createRequester({ isBlocked: onlyLoopback });
  onClose(() => created.close());
  return created;
}

type LogEntry = { msg: string; fields: Record<string, unknown> };

function recordingLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const record = (fields: object, msg: string) =>
    entries.push({ msg, fields: fields as Record<string, unknown> });
  return { logger: { info: record, warn: record, error: record }, entries };
}

/** 回一个文件：类型、可选的 Content-Disposition */
const file =
  (data: Uint8Array, headers: Record<string, string> = {}): Handler =>
  (_request, response) => {
    response.writeHead(200, { 'content-length': String(data.length), ...headers });
    response.end(Buffer.from(data));
  };

/** 先写一段开头，再写 count 个 1 MB 的零（不说 Content-Length，分块传输）；连接断开就停 */
const stream =
  (
    head: Uint8Array,
    count: number,
    {
      written = { bytes: 0 },
      after,
    }: {
      /** 写出去的字节数记在这里 */
      written?: { bytes: number };
      /** 等它落定了才开始回 */
      after?: Promise<unknown>;
    } = {},
  ): Handler =>
  (_request, response) => {
    let closed = false;
    response.on('close', () => (closed = true));
    response.on('error', () => {});
    void (after ?? Promise.resolve()).then(() => {
      if (closed) return;
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.write(Buffer.from(head));
      written.bytes += head.length;
      const chunk = Buffer.alloc(mb);
      let left = count;
      const pump = () => {
        while (left > 0 && !closed) {
          left--;
          written.bytes += chunk.length;
          if (!response.write(chunk)) return void response.once('drain', pump);
        }
        if (!closed) response.end();
      };
      pump();
    });
  };

/** 一个盒子：大小、类型、内容 */
const box = (type: string, ...content: number[][]) =>
  bytes(u32(8 + content.flat().length), type, ...content);

/** 带 moov/mvhd 的 MP4：时长 seconds 秒 */
const movie = (seconds: number) =>
  Uint8Array.from([
    ...mp4('isom', 'isom', 'mp41'),
    ...box('moov', [...box('mvhd', [0, 0, 0, 0], u32(0), u32(0), u32(1000), u32(seconds * 1000))]),
  ]);

/** 一个刚刚还能连、现在没有人听的本机端口 */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

describe('网址', () => {
  it('去掉首尾空白；没写协议的补成 https；冒号后面是数字的是端口', () => {
    expect(normalizeUrl('  example.com/a.png ')?.text).toBe('https://example.com/a.png');
    expect(normalizeUrl('www.example.com')?.url.href).toBe('https://www.example.com/');
    expect(normalizeUrl('example.com:8080/x.pdf')?.text).toBe('https://example.com:8080/x.pdf');
    expect(normalizeUrl('http://example.com/a')?.text).toBe('http://example.com/a');
    // 以 // 开头的（省略协议的写法）：补成 https: 加原文
    expect(normalizeUrl('//example.com/a.png')?.text).toBe('https://example.com/a.png');
    expect(normalizeUrl(' //example.com/a.png')?.url.href).toBe('https://example.com/a.png');
    expect(normalizeUrl('HTTPS://Example.com/猫.jpg')?.url.href).toBe(
      'https://example.com/%E7%8C%AB.jpg',
    );
  });

  it('不是 http、https，拼不出网址的：没有', () => {
    for (const raw of [
      '',
      '   ',
      'ftp://example.com/a',
      'javascript:alert(1)',
      'http://',
      'file:///etc/passwd',
    ]) {
      expect(normalizeUrl(raw), raw).toBeUndefined();
    }
  });
});

describe('没准备成的原因', () => {
  it('照发给模型的原文', () => {
    expect({ ...downloadReasons, http: downloadReasons.http(404) }).toEqual({
      invalidUrl: '网址无效',
      blocked: '不能访问内网地址',
      http: '下载失败（HTTP 404）',
      network: '下载失败：网络错误',
      timeout: '下载超时',
      webpage: '网址指向网页，不是文件；请用 fetch 读取',
      unsupported: '不支持此类型的文件',
      tooLarge: '文件超过 50 MB',
      overTotal: '超出一次合计 100 MB 的上限',
    });
  });
});

describe('准备网址', () => {
  it('几种类型：按她给的先后，带名称、类型、大类、字节、数据、宽高、时长、Telegram 的发法、网址', async () => {
    const cat = png(1280, 960);
    const web = await serve(
      router({
        '/img/cat.png': file(cat, { 'content-type': 'image/png' }),
        '/report': file(samples['application/pdf'], {
          'content-type': 'application/pdf',
          'content-disposition': `attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf`,
        }),
        '/files/plan.docx': file(samples['application/zip'], {
          'content-type': 'application/octet-stream',
        }),
        '/clip.mp4': file(movie(12), { 'content-type': 'video/mp4' }),
        '/fun.gif': file(samples['image/gif'], { 'content-type': 'image/gif' }),
        '/song.mp3': file(samples['audio/mpeg'], { 'content-type': 'audio/mpeg' }),
        '/data.csv': file(utf8('a,b\n1,2\n'), { 'content-type': 'text/csv; charset=utf-8' }),
      }),
    );
    const paths = [
      '/img/cat.png',
      '/report',
      '/files/plan.docx',
      '/clip.mp4',
      '/fun.gif',
      '/song.mp3',
      '/data.csv',
    ];
    const urls = paths.map((path) => `${web.origin}${path}`);

    const { files, failed } = await prepareUrls(urls, { requester: requester() });

    expect(failed).toEqual([]);
    expect(
      files.map(({ index, name, mediaType, category, send, url }) => ({
        index,
        name,
        mediaType,
        category,
        send,
        url,
      })),
    ).toEqual([
      {
        index: 0,
        name: 'cat.png',
        mediaType: 'image/png',
        category: 'image',
        send: 'photo',
        url: urls[0],
      },
      {
        index: 1,
        name: '报告.pdf',
        mediaType: 'application/pdf',
        category: 'document',
        send: 'document',
        url: urls[1],
      },
      {
        index: 2,
        name: 'plan.docx',
        mediaType: docx,
        category: 'document',
        send: 'document',
        url: urls[2],
      },
      {
        index: 3,
        name: 'clip.mp4',
        mediaType: 'video/mp4',
        category: 'video',
        send: 'video',
        url: urls[3],
      },
      {
        index: 4,
        name: 'fun.gif',
        mediaType: 'image/gif',
        category: 'image',
        send: 'animation',
        url: urls[4],
      },
      {
        index: 5,
        name: 'song.mp3',
        mediaType: 'audio/mpeg',
        category: 'audio',
        send: 'audio',
        url: urls[5],
      },
      {
        index: 6,
        name: 'data.csv',
        mediaType: 'text/csv',
        category: 'text',
        send: 'document',
        url: urls[6],
      },
    ]);
    expect(files[0]).toMatchObject({ width: 1280, height: 960, bytes: cat.length, data: cat });
    expect(files[3]!.duration).toBe(12);
    expect(files[1]).not.toHaveProperty('width');
    expect(files[1]).not.toHaveProperty('duration');
    expect(files[6]!.data).toEqual(utf8('a,b\n1,2\n'));
  });

  it('MP4、MOV 带上视频显示的宽高（竖拍的对调）和时长；Telegram 的发法不受宽高影响；WebM 不读宽高', async () => {
    const web = await serve(
      router({
        '/wide.mp4': file(movieFile({ width: 1920, height: 1080, seconds: 7 }), {
          'content-type': 'video/mp4',
        }),
        '/tall.mp4': file(movieFile({ width: 1920, height: 1080, matrix: matrices.quarter }), {
          'content-type': 'video/mp4',
        }),
        // 宽高之和超过一万：照片会改按文件发，视频照旧是视频
        '/huge.mp4': file(movieFile({ width: 8000, height: 4000 }), {
          'content-type': 'video/mp4',
        }),
        '/clip.mov': file(movieFile({ width: 640, height: 480, brand: 'qt  ' }), {
          'content-type': 'video/quicktime',
        }),
        '/clip.webm': file(samples['video/webm'], { 'content-type': 'video/webm' }),
        '/bare.mp4': file(movie(5), { 'content-type': 'video/mp4' }),
        // 分段的 MP4（empty_moov）：mvhd 里的时长是 0
        '/fragmented.mp4': file(movieFile({ width: 640, height: 360, seconds: 0 }), {
          'content-type': 'video/mp4',
        }),
      }),
    );
    const paths = [
      '/wide.mp4',
      '/tall.mp4',
      '/huge.mp4',
      '/clip.mov',
      '/clip.webm',
      '/bare.mp4',
      '/fragmented.mp4',
    ];

    const { files, failed } = await prepareUrls(
      paths.map((path) => `${web.origin}${path}`),
      { requester: requester() },
    );

    expect(failed).toEqual([]);
    expect(
      files.map(({ name, width, height, duration, send }) => ({
        name,
        width,
        height,
        duration,
        send,
      })),
    ).toEqual([
      { name: 'wide.mp4', width: 1920, height: 1080, duration: 7, send: 'video' },
      { name: 'tall.mp4', width: 1080, height: 1920, duration: 3, send: 'video' },
      { name: 'huge.mp4', width: 8000, height: 4000, duration: 3, send: 'video' },
      { name: 'clip.mov', width: 640, height: 480, duration: 3, send: 'document' },
      {
        name: 'clip.webm',
        width: undefined,
        height: undefined,
        duration: undefined,
        send: 'document',
      },
      // 没有视频轨（只有 mvhd）：只有时长
      { name: 'bare.mp4', width: undefined, height: undefined, duration: 5, send: 'video' },
      // 时长是 0 当作读不出：只有宽高
      { name: 'fragmented.mp4', width: 640, height: 360, duration: undefined, send: 'video' },
    ]);
    expect(files[4]).not.toHaveProperty('width');
    expect(files[5]).not.toHaveProperty('width');
    expect(files[6]).not.toHaveProperty('duration');
  });

  it('跟随跳转：文件名取最终网址的最后一段；记下的网址是她给的', async () => {
    const web = await serve(
      router({
        '/go': status(302, { location: '/real/%E7%8C%AB.jpg?size=big' }),
        '/real/%E7%8C%AB.jpg': file(samples['image/jpeg'], { 'content-type': 'image/jpeg' }),
      }),
    );

    const { files } = await prepareUrls([`${web.origin}/go`], { requester: requester() });

    expect(files.map(({ name, url }) => [name, url])).toEqual([['猫.jpg', `${web.origin}/go`]]);
  });

  it('文件名：服务器给的优先；路径是 / 时用 file；扩展名对不上时换成认出的类型的', async () => {
    const web = await serve(
      router({
        '/': file(samples['application/pdf'], { 'content-type': 'application/pdf' }),
        '/x.png': file(samples['application/pdf'], { 'content-type': 'image/png' }),
        '/photo.jpeg': file(samples['image/jpeg'], { 'content-type': 'image/jpeg' }),
        '/dl': file(samples['image/png'], {
          'content-disposition': 'attachment; filename="../../screen shot"',
        }),
      }),
    );

    const { files, failed } = await prepareUrls(
      ['/', '/x.png', '/photo.jpeg', '/dl'].map((path) => `${web.origin}${path}`),
      { requester: requester() },
    );

    expect(failed).toEqual([]);
    expect(files.map((item) => [item.name, item.mediaType])).toEqual([
      ['file.pdf', 'application/pdf'],
      // 服务器报的类型和内容不符：信内容
      ['x.pdf', 'application/pdf'],
      ['photo.jpeg', 'image/jpeg'],
      ['screen shot.png', 'image/png'],
    ]);
  });

  it('服务器在 Content-Disposition 里直接写 UTF-8 字节的文件名：照 UTF-8 解开', async () => {
    // Node 的 HTTP 服务写不出这种响应头，直接写字节
    const server = createServer((socket) => {
      socket.once('data', () => {
        const body = Buffer.from(samples['application/pdf']);
        socket.end(
          Buffer.concat([
            Buffer.from('HTTP/1.1 200 OK\r\nContent-Disposition: attachment; filename="'),
            Buffer.from('../报告 终版'),
            Buffer.from(`"\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
            body,
          ]),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onClose(() => new Promise((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;

    const { files } = await prepareUrls([`http://127.0.0.1:${port}/download`], {
      requester: requester(),
    });

    expect(files.map(({ name }) => name)).toEqual(['报告 终版.pdf']);
  });

  it('响应压缩过：解压以后再认', async () => {
    const web = await serve(
      ok(gzipSync(Buffer.from(samples['application/pdf'])), {
        'content-type': 'application/pdf',
        'content-encoding': 'gzip',
      }),
    );

    const { files } = await prepareUrls([`${web.origin}/a.pdf`], { requester: requester() });

    expect(files[0]).toMatchObject({
      mediaType: 'application/pdf',
      data: samples['application/pdf'],
    });
  });

  it('下载出错的原因：HTTP 状态码、网络错误、内网地址', async () => {
    const web = await serve(
      router({
        '/missing': status(404),
        '/broken': status(500),
        '/forbidden': status(403),
      }),
    );
    const port = await closedPort();

    const { files, failed } = await prepareUrls(
      [
        `${web.origin}/missing`,
        `${web.origin}/broken`,
        `${web.origin}/forbidden`,
        `http://127.0.0.1:${port}/a.png`,
      ],
      { requester: requester() },
    );
    // 默认的检查拦本机地址
    const strict = createRequester();
    onClose(() => strict.close());
    const blocked = await prepareUrls([`${web.origin}/missing`], { requester: strict });

    expect(files).toEqual([]);
    expect(failed.map(({ index, reason }) => [index, reason])).toEqual([
      [0, '下载失败（HTTP 404）'],
      [1, '下载失败（HTTP 500）'],
      [2, '下载失败（HTTP 403）'],
      [3, '下载失败：网络错误'],
    ]);
    expect(failed[0]!.url).toBe(`${web.origin}/missing`);
    expect(blocked.failed.map(({ reason }) => reason)).toEqual(['不能访问内网地址']);
  });

  it('超时：每个网址各自的时限到了是「下载超时」，别的照常', async () => {
    const web = await serve(
      router({
        '/slow': () => {},
        '/fast.png': file(samples['image/png'], { 'content-type': 'image/png' }),
      }),
    );

    const { files, failed } = await prepareUrls([`${web.origin}/slow`, `${web.origin}/fast.png`], {
      requester: requester(),
      timeoutMs: 300,
    });

    expect(failed.map(({ reason }) => reason)).toEqual(['下载超时']);
    expect(files.map(({ name }) => name)).toEqual(['fast.png']);
  });

  it('网页：服务器报 text/html，或内容像 HTML（报的是别的类型）', async () => {
    const web = await serve(
      router({
        '/page': ok('<!doctype html><title>新闻</title>', {
          'content-type': 'text/html; charset=utf-8',
        }),
        '/fake.jpg': ok('<html><body>登录</body></html>', { 'content-type': 'image/jpeg' }),
        '/xhtml': ok('随便', { 'content-type': 'application/xhtml+xml' }),
      }),
    );

    const { failed } = await prepareUrls(
      ['/page', '/fake.jpg', '/xhtml'].map((path) => `${web.origin}${path}`),
      { requester: requester() },
    );

    expect(failed.map(({ reason }) => reason)).toEqual(
      Array.from({ length: 3 }, () => '网址指向网页，不是文件；请用 fetch 读取'),
    );
  });

  it('不支持此类型的文件：认不出、不在收的类型里、空的', async () => {
    const web = await serve(
      router({
        '/setup.exe': file(bytes([0x4d, 0x5a, 0x90, 0, 3, 0]), {
          'content-type': 'application/octet-stream',
        }),
        '/script.py': file(utf8('print(1)\n'), { 'content-type': 'text/x-python' }),
        '/empty.txt': file(new Uint8Array(), { 'content-type': 'text/plain' }),
      }),
    );

    const { failed } = await prepareUrls(
      ['/setup.exe', '/script.py', '/empty.txt'].map((path) => `${web.origin}${path}`),
      { requester: requester() },
    );

    expect(failed.map(({ reason }) => reason)).toEqual(
      Array.from({ length: 3 }, () => '不支持此类型的文件'),
    );
  });

  it('文本：只收 TXT、Markdown、CSV、JSON，有扩展名时由扩展名定，脚本、代码、网页文件报 text/plain 也不发；没有扩展名时看服务器报的类型，别的当 TXT', async () => {
    // 像 GitHub 的 raw 链接：什么文件都报 text/plain
    const plain = { 'content-type': 'text/plain; charset=utf-8' };
    const web = await serve(
      router({
        '/install.sh': file(utf8('#!/bin/sh\nset -e\necho install\n'), plain),
        '/script.py': file(utf8('print("hi")\n'), plain),
        '/page.html': file(utf8('<!-- 页面 -->\n<div>你好</div>\n'), plain),
        '/notes.md': file(utf8('# 标题\n'), plain),
        '/data.json': file(utf8('{"a":1}'), plain),
        '/README': file(utf8('说明\n'), plain),
        '/api/items': file(utf8('[1,2]'), { 'content-type': 'application/json' }),
        '/export': file(utf8('a,b\n1,2\n'), { 'content-type': 'text/csv' }),
        '/release/version-1.2': file(utf8('变更\n'), {
          'content-type': 'application/octet-stream',
        }),
      }),
    );
    const paths = [
      '/install.sh',
      '/script.py',
      '/page.html',
      '/notes.md',
      '/data.json',
      '/README',
      '/api/items',
      '/export',
      '/release/version-1.2',
    ];

    const { files, failed } = await prepareUrls(
      paths.map((path) => `${web.origin}${path}`),
      { requester: requester() },
    );

    expect(failed.map(({ index, reason }) => [index, reason])).toEqual([
      [0, '不支持此类型的文件'],
      [1, '不支持此类型的文件'],
      [2, '不支持此类型的文件'],
    ]);
    expect(files.map(({ name, mediaType, send }) => [name, mediaType, send])).toEqual([
      ['notes.md', 'text/markdown', 'document'],
      ['data.json', 'application/json', 'document'],
      ['README.txt', 'text/plain', 'document'],
      ['items.json', 'application/json', 'document'],
      ['export.csv', 'text/csv', 'document'],
      ['version-1.2.txt', 'text/plain', 'document'],
    ]);
  });

  it('网址的最后一段是动态网页（php、asp、aspx、jsp、cgi）、没给文件名的文本：当作没有扩展名，看服务器报的类型', async () => {
    const csv = utf8('a,b\n1,2\n');
    const web = await serve(
      router({
        '/export.php': file(csv, { 'content-type': 'text/csv' }),
        '/data.ASPX': file(utf8('{"a":1}'), { 'content-type': 'application/json; charset=utf-8' }),
        '/run.cgi': file(utf8('结果\n'), { 'content-type': 'application/octet-stream' }),
        '/list.jsp': file(utf8('说明\n')),
        // 给了文件名的照文件名认
        '/get.php': file(csv, {
          'content-type': 'text/csv',
          'content-disposition': 'attachment; filename="script.php"',
        }),
        '/named.asp': file(csv, {
          'content-type': 'text/plain',
          'content-disposition': 'attachment; filename="report.csv"',
        }),
        // 二进制照旧按内容认、换扩展名；像网页的照旧是网页
        '/image.php': file(samples['image/png'], { 'content-type': 'image/png' }),
        '/page.php': file(utf8('<!doctype html><title>x</title>'), {
          'content-type': 'text/plain',
        }),
      }),
    );
    const paths = [
      '/export.php?format=csv',
      '/data.ASPX',
      '/run.cgi',
      '/list.jsp',
      '/get.php',
      '/named.asp',
      '/image.php',
      '/page.php',
    ];

    const { files, failed } = await prepareUrls(
      paths.map((path) => `${web.origin}${path}`),
      { requester: requester() },
    );

    expect(files.map(({ index, name, mediaType }) => [index, name, mediaType])).toEqual([
      [0, 'export.csv', 'text/csv'],
      [1, 'data.json', 'application/json'],
      [2, 'run.txt', 'text/plain'],
      [3, 'list.txt', 'text/plain'],
      [5, 'report.csv', 'text/csv'],
      [6, 'image.png', 'image/png'],
    ]);
    expect(failed.map(({ index, reason }) => [index, reason])).toEqual([
      [4, '不支持此类型的文件'],
      [7, '网址指向网页，不是文件；请用 fetch 读取'],
    ]);
  });

  it('超过 50 MB：Content-Length 写着超过的不读；一直写的读到 50 MB 就停下，不读完', async () => {
    const written = { bytes: 0 };
    const web = await serve(
      router({
        '/declared.pdf': (_request, response: ServerResponse) => {
          response.writeHead(200, {
            'content-type': 'application/pdf',
            'content-length': String(60 * mb),
          });
          response.write(Buffer.from(samples['application/pdf']));
          // 后面不再写：读它的话会一直等到超时
        },
        '/endless.pdf': stream(samples['application/pdf'], 1000, { written }),
      }),
    );
    const exact = Buffer.alloc(maxFileBytes);
    exact.set(samples['application/pdf']);
    const exactWeb = await serve(file(exact, { 'content-type': 'application/pdf' }));

    const { files, failed } = await prepareUrls(
      [`${web.origin}/declared.pdf`, `${web.origin}/endless.pdf`, `${exactWeb.origin}/exact.pdf`],
      { requester: requester(), timeoutMs: 10_000 },
    );

    expect(failed.map(({ index, reason }) => [index, reason])).toEqual([
      [0, '文件超过 50 MB'],
      [1, '文件超过 50 MB'],
    ]);
    // 正好 50 MB 的照收
    expect(files.map(({ index, bytes: size }) => [index, size])).toEqual([[2, maxFileBytes]]);
    // 一直写的那个：连接断开以后不再写，远没有写完 1000 MB
    expect(written.bytes).toBeLessThan(200 * mb);
  });

  it('合计超过 100 MB：按先后累加，会超的那一个跳过，后面加上还不超的照样准备好', async () => {
    const pdf = samples['application/pdf'];
    const web = await serve(
      router({
        '/a.pdf': stream(pdf, 45),
        '/b.pdf': stream(pdf, 45),
        '/c.pdf': stream(pdf, 20),
        '/d.pdf': stream(pdf, 5),
      }),
    );

    const { files, failed } = await prepareUrls(
      ['/a.pdf', '/b.pdf', '/c.pdf', '/d.pdf'].map((path) => `${web.origin}${path}`),
      { requester: requester(), timeoutMs: 10_000 },
    );

    expect(files.map(({ name }) => name)).toEqual(['a.pdf', 'b.pdf', 'd.pdf']);
    expect(failed.map(({ index, reason }) => [index, reason])).toEqual([
      [2, '超出一次合计 100 MB 的上限'],
    ]);
    expect(files.reduce((sum, item) => sum + item.bytes, 0)).toBeLessThanOrEqual(100 * mb);
  });

  it('所有下载合起来读到超过 150 MB 时，停掉还在进行的（含还在等响应头的），原因是超出合计', async () => {
    const pdf = samples['application/pdf'];
    // a、b、c 各 49 MB 马上回（合起来 147 MB，都读得完）；x 一直不回；d 等 a、b、c 都下载完了（日志里有三行
    // ok：服务器写完时客户端不一定读完了）才开始回，读到 3 MB 多一点时合起来超过 150 MB
    let finished = 0;
    let allFinished: () => void = () => {};
    const first = new Promise<void>((resolve) => (allFinished = resolve));
    const record = (fields: object, msg: string) => {
      if (msg === 'send_file.download' && (fields as { outcome?: string }).outcome === 'ok') {
        if (++finished === 3) allFinished();
      }
    };
    const logger: Logger = { info: record, warn: record, error: record };
    const written = { bytes: 0 };
    const web = await serve(
      router({
        '/a.pdf': stream(pdf, 49),
        '/b.pdf': stream(pdf, 49),
        '/c.pdf': stream(pdf, 49),
        '/x.pdf': () => {},
        '/d.pdf': stream(pdf, 49, { after: first, written }),
      }),
    );

    const { files, failed } = await prepareUrls(
      ['/a.pdf', '/b.pdf', '/c.pdf', '/x.pdf', '/d.pdf'].map((path) => `${web.origin}${path}`),
      { requester: requester(), timeoutMs: 10_000, logger },
    );

    // 读完的 a、b、c 照先后累加：c 会让合计超过 100 MB，跳过
    expect(files.map(({ name }) => name)).toEqual(['a.pdf', 'b.pdf']);
    expect(failed.map(({ index, reason }) => [index, reason])).toEqual([
      [2, '超出一次合计 100 MB 的上限'],
      [3, '超出一次合计 100 MB 的上限'],
      [4, '超出一次合计 100 MB 的上限'],
    ]);
    // d 被停掉了：远没有写完 49 MB
    expect(written.bytes).toBeLessThan(40 * mb);
  });

  it('各网址同时下载', async () => {
    // 两个请求都到了才一起回：一个一个下载的话第一个会等到超时
    const waiting: Array<() => void> = [];
    const together: Handler = (request, response) => {
      waiting.push(() =>
        file(samples['image/png'], { 'content-type': 'image/png' })(request, response),
      );
      if (waiting.length === 2) for (const respond of waiting) respond();
    };
    const web = await serve(router({ '/a.png': together, '/b.png': together }));

    const { files, failed } = await prepareUrls([`${web.origin}/a.png`, `${web.origin}/b.png`], {
      requester: requester(),
      timeoutMs: 2000,
    });

    expect(failed).toEqual([]);
    expect(files.map(({ name }) => name)).toEqual(['a.png', 'b.png']);
  });

  it('网址无效的不下载；补全以后相同的（片段不算）只下载一次，留第一次出现的位置', async () => {
    const web = await serve(ok(Buffer.from(samples['image/png']), { 'content-type': 'image/png' }));
    const url = `${web.origin}/a.png`;

    const { files, failed } = await prepareUrls(
      ['ftp://example.com/a.png', ` ${url} `, '', url, `${url}#片段`],
      { requester: requester() },
    );

    expect(web.requests).toHaveLength(1);
    expect(files.map(({ index, url: from }) => [index, from])).toEqual([[1, url]]);
    expect(failed).toEqual([
      { index: 0, url: 'ftp://example.com/a.png', reason: '网址无效' },
      { index: 2, url: '', reason: '网址无效' },
    ]);
  });

  it('被中止：照原样抛出，不算某个网址的原因；已经中止时不发请求', async () => {
    const web = await serve(() => {});
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);

    const error = await prepareUrls([`${web.origin}/a.png`, `${web.origin}/b.png`], {
      requester: requester(),
      signal: controller.signal,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(FetchError);
    expect((error as FetchError).kind).toBe('aborted');

    const idle = await serve(ok('不该收到'));
    await expect(
      prepareUrls([`${idle.origin}/a.png`], {
        requester: requester(),
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow();
    expect(idle.requests).toHaveLength(0);
  });

  it('日志：每个网址下载完一行 send_file.download，有结果、字节数、耗时、媒体类型；不记网址和文件名', async () => {
    const web = await serve(
      router({
        '/secret-name.png': file(samples['image/png'], { 'content-type': 'image/png' }),
        '/gone': status(404),
        '/page': ok('<html></html>', { 'content-type': 'text/html' }),
      }),
    );
    const { logger, entries } = recordingLogger();

    await prepareUrls(
      ['/secret-name.png', '/gone', '/page', 'ftp://nope'].map((path) =>
        path.startsWith('/') ? `${web.origin}${path}` : path,
      ),
      { requester: requester(), logger },
    );

    const lines = entries.filter((entry) => entry.msg === 'send_file.download');
    expect(lines.map(({ fields }) => fields.outcome).sort()).toEqual(['http', 'ok', 'webpage']);
    const okLine = lines.find(({ fields }) => fields.outcome === 'ok')!;
    expect(okLine.fields).toMatchObject({
      bytes: samples['image/png'].length,
      mediaType: 'image/png',
    });
    expect(typeof okLine.fields.durationMs).toBe('number');
    expect(lines.find(({ fields }) => fields.outcome === 'http')!.fields.status).toBe(404);
    const json = JSON.stringify(entries);
    expect(json).not.toContain('secret-name');
    expect(json).not.toContain(String(web.port));
  });
});
