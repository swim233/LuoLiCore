import { ChatBubble, ChatMentions } from '../../../src/chat';
import type { ChatPart } from '../../../src/chat';
import { Stage } from '../../components/Stage';
import { Group } from '../shared';
import { album, filesPart } from './file-samples';
import type { SampleName } from './file-samples';

/* 「气泡里的块」页里她发出的文件（files 块）的各种状态：
   留着的（网页会话）：一张图片、动图、相册（图片加视频）、单独的视频、音频、一份文档、一组文件、各种文档的颜色、分成两组、部分失败、相册的各种排法（2 到 10 张）；
   没保存的（Telegram 会话里发出以后已经删了）：单个文档、图片、视频，相册（每张一张卡片），一组文件；
   窄的气泡：卡片排成两行。
   每个状态是一条助手的气泡，文件块前后各有一句她说的话（看和文字之间的间距）。 */
type Item = [title: string, parts: ChatPart[], width?: number];

const sandwich = (
  name: SampleName,
  before = '发给你了。',
  after = '有需要再叫我。',
): ChatPart[] => [{ kind: 'text', text: before }, filesPart(name), { kind: 'text', text: after }];

const KEPT: Item[] = [
  ['一张图片，带说明文字', sandwich('image', '找到了，发给你', '需要的话我再找几张。')],
  ['说明文字：只有网址能点', [filesPart('caption')]],
  ['动图（照图片画）', [filesPart('animation')]],
  [
    '相册：图片加视频，带说明文字',
    sandwich('album', '好的，照片和视频都在这里。', '视频大概 8 秒。'),
  ],
  ['单独的视频（浏览器自带的控件）', [filesPart('video')]],
  ['音频，带说明文字', [filesPart('audio')]],
  ['一组音频', [filesPart('audios')]],
  ['一份文档', sandwich('doc', '说明书在这里。', '一共 12 页。')],
  ['一组文件', sandwich('docs', '整理好了。', '有要改的地方随时说。')],
  ['各种文档（图标和颜色按类型）', [filesPart('mixed')]],
  ['分成两组：说明文字在第一组下面', [filesPart('twoGroups')]],
  [
    '部分失败：1 个未发送',
    sandwich('unsent', '有一张没取到，其余的发给你。', '第三张的链接已经失效。'),
  ],
];

const GONE: Item[] = [
  ['没保存：文档', [filesPart('goneDoc')]],
  ['没保存：图片', [filesPart('goneImage')]],
  ['没保存：视频', [filesPart('goneVideo')]],
  ['没保存：相册，每张一张卡片', [filesPart('goneAlbum')]],
  ['没保存：一组文件（音频、表格、压缩包）', [filesPart('goneGroup')]],
];

/** 窄的气泡：卡片和没保存的卡片排成两行 */
const NARROW: Item[] = [
  ['窄：文档', [filesPart('doc')], 320],
  ['窄：没保存', [filesPart('goneDoc')], 320],
];

const ALBUM_SIZES = [2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

function Bubble({ parts, width }: { parts: ChatPart[]; width?: number }) {
  return (
    <div className="sc-chat-col" style={width ? { width } : undefined}>
      <ChatBubble
        role="assistant"
        side="start"
        name="洛璃"
        at={new Date(2026, 11, 8, 11, 20)}
        abortMark="（已中止）"
        isNew={false}
        parts={parts}
      />
    </div>
  );
}

function List({ id, items }: { id: string; items: Item[] }) {
  return (
    <div className="sc-chat-list" data-demo={id}>
      {items.map(([title, parts, width]) => (
        <div className="sc-chat-item" key={title}>
          <div className="sc-chat-cap">{title}</div>
          <Bubble parts={parts} width={width} />
        </div>
      ))}
    </div>
  );
}

export function FilesStatesBlock() {
  return (
    <Group id="chat-files">
      <ChatMentions value={{ name: '洛璃', wakeWords: ['nori'] }}>
        <h4 className="sc-h4">留着的文件</h4>
        <Stage kind="lit">
          <List id="chat-files-kept" items={KEPT} />
        </Stage>
        <h4 className="sc-h4">没保存的文件</h4>
        <Stage kind="lit">
          <List id="chat-files-gone" items={[...GONE, ...NARROW]} />
        </Stage>
        <h4 className="sc-h4">相册的排法</h4>
        <Stage kind="lit">
          <div className="sc-chat-list" data-demo="chat-files-albums">
            {ALBUM_SIZES.map((n) => (
              <div className="sc-chat-item" key={n}>
                <div className="sc-chat-cap">{n} 张</div>
                <Bubble parts={[{ kind: 'files', groups: [{ kind: 'album', files: album(n) }] }]} />
              </div>
            ))}
          </div>
        </Stage>
      </ChatMentions>
    </Group>
  );
}
