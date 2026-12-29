import { describe, expect, it } from 'vitest';
import type { SentFilesUi } from '../../server/types';
import type { ChatMessage } from '../../server/types';
import { partsOfChat, partsOfRow } from './bubble';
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
});
