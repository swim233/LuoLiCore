import type { ServerResponse } from 'node:http';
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
import { maxFileBytes, prepareUrls } from './download.js';
import { bytes, matrices, movieFile, mp4, png, samples, u32, utf8 } from './test-files.js';

afterEach(closeAll);

const mb = 1024 * 1024;

/** 只放行 127.0.0.1 的请求器 */
function requester() {
  const created = createRequester({ isBlocked: onlyLoopback });
  onClose(() => created.close());
  return created;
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

/**
 * 一个没有东西在听的本地地址。小于 1024 的端口要有权限才能开，不会被别的用例占走；开一个再关掉的会
 */
const refusedURL = 'http://127.0.0.1:2';

const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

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

  it('下载出错的原因：HTTP 状态码、网络错误、内网地址', async () => {
    const web = await serve(
      router({
        '/missing': status(404),
        '/broken': status(500),
        '/forbidden': status(403),
      }),
    );

    const { files, failed } = await prepareUrls(
      [
        `${web.origin}/missing`,
        `${web.origin}/broken`,
        `${web.origin}/forbidden`,
        `${refusedURL}/a.png`,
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
});
