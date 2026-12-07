import { describe, expect, it } from 'vitest';
import type { SentFilesUi } from '../../server/types';
import type { ChatMessage } from '../../server/types';
import { partsOfChat, partsOfRow } from './bubble';
import {
  downloadHref,
  fileHref,
  filesPartOfUi,
  sentFilesOf,
  sentFilesPart,
  unsentLine,
} from './sent-files';
import type { MsgRow } from './types';

/* 她发出的文件：核心服务给的 SentFilesUi 变成库的 files 块，历史消息和自己这个标签页里正在出的回复共用一个转换 */
const photo = (over: Partial<SentFilesUi['groups'][number]['files'][number]> = {}) => ({
  kind: 'image' as const,
  name: 'cat.jpg',
  mediaType: 'image/jpeg',
  format: 'JPEG',
  bytes: 626688,
  size: '612 KB',
  width: 1280,
  height: 960,
  send: 'photo' as const,
  file: 'luoli-file:abc123.jpg',
  ...over,
});
const ui = (over: Partial<SentFilesUi> = {}): SentFilesUi => ({
  type: 'luoli-sent-files',
  groups: [{ kind: 'single', files: [photo()] }],
  failed: [],
  ...over,
});
const output = (u: unknown) => ({
  type: 'luoli-content',
  parts: [{ type: 'text', text: '已发送 1 个文件：cat.jpg' }],
  ui: u,
});

describe('地址的拼法', () => {
  it('file 换成 /api/files/<名字>；下载是再加 ?download=<编码后的文件名>', () => {
    expect(fileHref('luoli-file:abc123.jpg')).toBe('/api/files/abc123.jpg');
    expect(downloadHref('/api/files/abc123.jpg', 'cat.jpg')).toBe(
      '/api/files/abc123.jpg?download=cat.jpg',
    );
  });
  it('文件名里有中文、空格、#、?、&、% 时编码进一段，不会截断地址', () => {
    const name = '我的 报告#1?草稿&终稿 100%.pdf';
    const href = downloadHref('/api/files/x.pdf', name);
    expect(href).toBe(`/api/files/x.pdf?download=${encodeURIComponent(name)}`);
    expect(href).not.toMatch(/[ #]/);
    const q = new URL(href, 'http://localhost').searchParams.get('download');
    expect(q).toBe(name);
  });
  it('存储里的名字也编码（实际是 <哈希>.<扩展名>，不受影响）', () => {
    expect(fileHref('luoli-file:a b#c.mp4')).toBe('/api/files/a%20b%23c.mp4');
  });
});

describe('SentFilesUi → files 块', () => {
  it('组 kind 原样，文件：种类、名称、meta=格式 · 大小、地址、下载、宽高', () => {
    const part = filesPartOfUi(ui());
    expect(part).toEqual({
      kind: 'files',
      groups: [
        {
          kind: 'single',
          files: [
            {
              kind: 'image',
              name: 'cat.jpg',
              meta: 'JPEG · 612 KB',
              src: '/api/files/abc123.jpg',
              download: '/api/files/abc123.jpg?download=cat.jpg',
              width: 1280,
              height: 960,
            },
          ],
        },
      ],
    });
  });

  it('四种组都原样带过去，组里的文件照先后', () => {
    const doc = (name: string) =>
      photo({ kind: 'document', name, format: 'PDF', size: '2.4 MB', file: undefined });
    const part = filesPartOfUi(
      ui({
        groups: [
          { kind: 'album', files: [photo({ name: 'a.jpg' }), photo({ name: 'b.jpg' })] },
          { kind: 'documents', files: [doc('c.pdf'), doc('d.pdf')] },
          {
            kind: 'audio',
            files: [
              photo({ kind: 'audio', name: 'e.mp3' }),
              photo({ kind: 'audio', name: 'f.mp3' }),
            ],
          },
          { kind: 'single', files: [doc('g.pdf')] },
        ],
      }),
    );
    expect(part.groups.map((g) => g.kind)).toEqual(['album', 'documents', 'audio', 'single']);
    expect(part.groups.map((g) => g.files.map((f) => f.name))).toEqual([
      ['a.jpg', 'b.jpg'],
      ['c.pdf', 'd.pdf'],
      ['e.mp3', 'f.mp3'],
      ['g.pdf'],
    ]);
  });

  it('没有 file（Telegram 会话里不存）就没有 src 和 download', () => {
    const f = filesPartOfUi(
      ui({ groups: [{ kind: 'single', files: [photo({ file: undefined })] }] }),
    ).groups[0]!.files[0]!;
    expect(f).not.toHaveProperty('src');
    expect(f).not.toHaveProperty('download');
    expect(f.meta).toBe('JPEG · 612 KB');
  });

  it('时长（秒）换成毫秒，宽高、时长读不出时不带', () => {
    const video = photo({
      kind: 'video',
      name: 'clip.mp4',
      format: 'MP4',
      size: '4.6 MB',
      width: 640,
      height: 360,
      duration: 8.2,
    });
    const noDims = photo({ kind: 'video', width: undefined, height: undefined });
    const part = filesPartOfUi(ui({ groups: [{ kind: 'album', files: [video, noDims] }] }));
    expect(part.groups[0]!.files[0]).toMatchObject({ width: 640, height: 360, durationMs: 8200 });
    expect(part.groups[0]!.files[1]).not.toHaveProperty('width');
    expect(part.groups[0]!.files[1]).not.toHaveProperty('durationMs');
  });

  it('说明文字原样；没发出的每个是「网址：原因」（全角冒号）；没有的不带', () => {
    expect(filesPartOfUi(ui())).not.toHaveProperty('caption');
    expect(filesPartOfUi(ui())).not.toHaveProperty('unsent');
    const part = filesPartOfUi(
      ui({
        caption: '三张里取到的两张',
        failed: [
          { url: 'https://example.com/x.jpg', reason: '下载失败（HTTP 404）' },
          { url: 'https://example.com/y.png', reason: '保存失败' },
        ],
      }),
    );
    expect(part.caption).toBe('三张里取到的两张');
    expect(part.unsent).toEqual([
      'https://example.com/x.jpg：下载失败（HTTP 404）',
      'https://example.com/y.png：保存失败',
    ]);
    expect(unsentLine({ url: 'u', reason: 'r' })).toBe('u：r');
  });
});

describe('什么时候换成文件块', () => {
  it('发送文件的两个工具、有结果、ui 认得出才换', () => {
    expect(sentFilesPart('send_file', 'output-available', output(ui()))?.kind).toBe('files');
    expect(sentFilesPart('send_text_file', 'output-available', output(ui()))?.kind).toBe('files');
  });

  it('别的工具、还在调用、出错：照旧是工具那一行', () => {
    expect(sentFilesPart('fetch', 'output-available', output(ui()))).toBeNull();
    expect(sentFilesPart('send_file', 'input-available', output(ui()))).toBeNull();
    expect(sentFilesPart('send_file', 'input-streaming', undefined)).toBeNull();
    expect(sentFilesPart('send_file', 'output-error', undefined)).toBeNull();
  });

  it('没有 ui、不是带图片的结果、ui 的类型不对：照旧', () => {
    expect(sentFilesPart('send_file', 'output-available', '已发送')).toBeNull();
    expect(sentFilesPart('send_file', 'output-available', undefined)).toBeNull();
    expect(
      sentFilesPart('send_file', 'output-available', { type: 'luoli-content', parts: [] }),
    ).toBeNull();
    expect(
      sentFilesPart('send_file', 'output-available', output({ ...ui(), type: 'other' })),
    ).toBeNull();
    expect(sentFilesPart('send_file', 'output-available', { ui: ui() })).toBeNull();
  });

  it('形状不对、字段缺了的 ui 一律当作没有，不抛错', () => {
    const f = photo();
    const bad: unknown[] = [
      null,
      'x',
      [],
      { type: 'luoli-sent-files' },
      { type: 'luoli-sent-files', groups: [] },
      { type: 'luoli-sent-files', groups: 'a', failed: [] },
      { type: 'luoli-sent-files', groups: [null], failed: [] },
      { type: 'luoli-sent-files', groups: [{ kind: 'weird', files: [f] }], failed: [] },
      { type: 'luoli-sent-files', groups: [{ kind: 'single', files: [] }], failed: [] },
      { type: 'luoli-sent-files', groups: [{ kind: 'single' }], failed: [] },
      {
        type: 'luoli-sent-files',
        groups: [{ kind: 'single', files: [{ ...f, kind: 'weird' }] }],
        failed: [],
      },
      {
        type: 'luoli-sent-files',
        groups: [{ kind: 'single', files: [{ ...f, name: '' }] }],
        failed: [],
      },
      {
        type: 'luoli-sent-files',
        groups: [{ kind: 'single', files: [{ ...f, name: 1 }] }],
        failed: [],
      },
      {
        type: 'luoli-sent-files',
        groups: [{ kind: 'single', files: [{ ...f, format: undefined }] }],
        failed: [],
      },
      {
        type: 'luoli-sent-files',
        groups: [{ kind: 'single', files: [{ ...f, size: 3 }] }],
        failed: [],
      },
      {
        type: 'luoli-sent-files',
        groups: [{ kind: 'single', files: [{ ...f, file: 'http://x/y' }] }],
        failed: [],
      },
      {
        type: 'luoli-sent-files',
        groups: [{ kind: 'single', files: [{ ...f, file: 'luoli-file:' }] }],
        failed: [],
      },
      {
        type: 'luoli-sent-files',
        groups: [{ kind: 'single', files: [{ ...f, file: 5 }] }],
        failed: [],
      },
      { ...ui(), caption: 5 },
      { ...ui(), failed: 'no' },
      { ...ui(), failed: [{ url: 'u' }] },
      { ...ui(), failed: [null] },
    ];
    for (const u of bad) {
      expect(sentFilesOf(output(u))).toBeNull();
      expect(sentFilesPart('send_file', 'output-available', output(u))).toBeNull();
    }
  });

  it('failed 缺了当作没有没发出的；宽高、时长写错了的类型只是不带，不让整块作废', () => {
    const { failed: _failed, ...noFailed } = ui();
    void _failed;
    const part = sentFilesPart('send_file', 'output-available', output(noFailed));
    expect(part).not.toBeNull();
    expect(part).not.toHaveProperty('unsent');
    const odd = sentFilesPart(
      'send_file',
      'output-available',
      output(
        ui({
          groups: [
            {
              kind: 'single',
              files: [photo({ width: '1' as unknown as number, height: -3, duration: Number.NaN })],
            },
          ],
        }),
      ),
    );
    const file = odd!.groups[0]!.files[0]!;
    expect(file).not.toHaveProperty('width');
    expect(file).not.toHaveProperty('height');
    expect(file).not.toHaveProperty('durationMs');
  });
});

/* 两条路：历史消息（数据接口、SSE 的 message 事件）和自己这个标签页里正在出的回复（对话接口的流）给出一样的块 */
const callId = 'call-1';
function rowWith(parts: unknown[]): MsgRow {
  return {
    seq: 2,
    id: 'm-2',
    role: 'assistant',
    createdAt: '2026-12-07T10:00:00.000Z',
    message: { id: 'm-2', role: 'assistant', parts, metadata: {} },
    tools: {},
    images: {},
  } as unknown as MsgRow;
}
function chatWith(parts: unknown[]): ChatMessage {
  return { id: 'm-2', role: 'assistant', parts } as unknown as ChatMessage;
}
const call = (tool: string, state: string, out?: unknown) => ({
  type: `tool-${tool}`,
  toolCallId: callId,
  state,
  input: { urls: ['https://example.com/cat.jpg'] },
  ...(out === undefined ? {} : { output: out }),
});

describe('历史消息和正在出的回复用同一个转换', () => {
  const full = ui({
    caption: '上个月在阳台拍的',
    groups: [
      {
        kind: 'album',
        files: [
          photo({ name: '我的 猫#1.jpg', file: 'luoli-file:aa.jpg' }),
          photo({
            kind: 'video',
            name: 'clip.mp4',
            format: 'MP4',
            size: '4.6 MB',
            duration: 8,
            file: 'luoli-file:bb.mp4',
          }),
        ],
      },
      {
        kind: 'documents',
        files: [
          photo({
            kind: 'document',
            name: 'a.md',
            format: 'Markdown',
            size: '3.2 KB',
            file: undefined,
          }),
        ],
      },
    ],
    failed: [{ url: 'https://example.com/x.jpg', reason: '下载失败（HTTP 404）' }],
  });
  const done = call('send_file', 'output-available', output(full));

  it('发出了文件：两条路给出的块一样，替代工具那一行，前后的文字照旧', () => {
    const text = (t: string) => ({ type: 'text', text: t });
    const fromRow = partsOfRow(rowWith([text('找到了'), done, text('需要再说')]));
    const fromChat = partsOfChat(chatWith([text('找到了'), done, text('需要再说')]), undefined);
    expect(fromRow).toEqual(fromChat);
    expect(fromRow.map((p) => p.kind)).toEqual(['text', 'files', 'text']);
    const files = fromRow[1]!;
    expect(files).toMatchObject({
      kind: 'files',
      caption: '上个月在阳台拍的',
      unsent: ['https://example.com/x.jpg：下载失败（HTTP 404）'],
    });
    expect(JSON.stringify(files)).toContain(
      `/api/files/aa.jpg?download=${encodeURIComponent('我的 猫#1.jpg')}`,
    );
  });

  it('send_text_file 同样；回复进行中（output-available 一到）文件就有，不用等写进历史', () => {
    const c = call('send_text_file', 'output-available', output(ui()));
    expect(partsOfChat(chatWith([c]), undefined)[0]?.kind).toBe('files');
    expect(partsOfRow(rowWith([c]))[0]?.kind).toBe('files');
  });

  it('还在调用、出错、没有 ui：两条路都照旧是工具那一行', () => {
    const cases = [
      call('send_file', 'input-available'),
      { ...call('send_file', 'output-error'), errorText: '没有发出任何文件' },
      call('send_file', 'output-available', '已发送'),
      call('send_file', 'output-available', output({ type: 'luoli-sent-files', groups: [] })),
    ];
    for (const c of cases) {
      expect(partsOfRow(rowWith([c]))[0]?.kind).toBe('tool');
      expect(partsOfChat(chatWith([c]), undefined)[0]?.kind).toBe('tool');
    }
  });
});
