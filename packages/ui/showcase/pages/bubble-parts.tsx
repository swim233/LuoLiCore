import { ChatBubble, ChatMentions } from '../../src/chat';
import type { ChatFile, ChatFileGroup, ChatPart } from '../../src/chat';
import { filesPart } from '../sections/chat/file-samples';
import type { SampleName } from '../sections/chat/file-samples';
import { pic } from '../sections/chat/samples';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 气泡里的块的页面定义：没有单个组件，讲的是 ChatPart（气泡的 parts 里的几种块）：文字、图片、思考、工具调用、她发出的文件。
   舞台里是一个助手的气泡，里面只有选中的那一种块（思考、工具是折叠的，点开看内容）；放大 1.4 倍，气泡摆在一个固定高度的框里靠上，
   折叠展开时居中的位置不跟着跳（框的高度照每种块展开以后的样子量的）。
   能调：看哪一种块、工具的状态、思考是不是还在进行、工具的结果带不带图、文件块是哪一种（相册、图片、视频、音频、文档、一组文件、没保存的）、有没有没发出去的。预设取块。
   脚本：指针去点开工具的折叠、收起，换工具出错；换成思考，点开、收起、思考中；再换图片、文件（相册、音频、没保存的）、文字；一轮走完回到初始值。
   文件块的演示数据在 sections/chat/file-samples.ts（不访问外网：图片现画，视频、音频是 public/media 里的小文件）。
   折叠头是 <summary>，库的折叠在点击里自己切换开合：脚本里的「点一下」是对它派发一次点击（click()），不动键盘焦点。
   表：ChatPart 每一种块一张，字段名由类型检查对着 ChatPart（Extract 出这一种）。 */

const BLOCKS = ['text', 'image', 'think', 'tool', 'files'] as const;

/** 文件块的各种样子 → 示例（没保存的取「相册，每张一张卡片」） */
const FILES_CASE: Record<string, SampleName> = {
  album: 'album',
  image: 'image',
  video: 'video',
  audio: 'audio',
  doc: 'doc',
  docs: 'docs',
  gone: 'goneAlbum',
};
/** 文件块里没发出去的那一行 */
const UNSENT = ['https://example.com/x.jpg：下载失败（HTTP 404）'];
const controls = [
  {
    key: 'block',
    label: '块',
    kind: 'seg',
    options: [
      ['text', '文字'],
      ['image', '图片'],
      ['think', '思考'],
      ['tool', '工具'],
      ['files', '文件'],
    ],
    init: 'tool',
  },
  {
    key: 'state',
    label: '工具状态',
    kind: 'seg',
    options: [
      ['ok', 'ok'],
      ['running', 'running'],
      ['error', 'error'],
    ],
    init: 'ok',
  },
  { key: 'streaming', label: '思考中', kind: 'switch', init: false },
  { key: 'image', label: '结果含图片', kind: 'switch', init: false },
  {
    key: 'files',
    label: '文件',
    kind: 'select',
    options: [
      ['album', '相册'],
      ['image', '图片'],
      ['video', '视频'],
      ['audio', '音频'],
      ['doc', '文档'],
      ['docs', '一组文件'],
      ['gone', '没保存'],
    ],
    init: 'album',
  },
  { key: 'unsent', label: '有没发出的', kind: 'switch', init: false },
] as const satisfies readonly Control[];
type PartsValues = ValuesOf<typeof controls>;

const THINK = Array.from(
  { length: 6 },
  (_, i) => `第 ${i + 1} 步：先想想周末的天气和路程，再看看大家的时间。`,
).join('\n');

/** 每种块展开以后气泡大概多高（像素，放大之前）：框固定这么高 */
const BOX_HEIGHT = { text: 70, image: 290, think: 280, tool: 310, files: 360 } as const;

/** 选中的那一种块（工具的状态、结果带不带图跟着调节） */
function partsOf(v: PartsValues): ChatPart[] {
  switch (v.block) {
    case 'text':
      return [{ kind: 'text', text: '上午九点在门口见～' }];
    case 'image':
      return [
        { kind: 'image', info: pic(200, 280, 160, 100), name: '月亮.jpg' },
        { kind: 'image', info: pic(30, 330, 90, 120), name: '星云.jpg' },
        { kind: 'image', info: null, name: '丢了.jpg' },
      ];
    case 'think':
      return [{ kind: 'think', text: THINK, sec: 3, streaming: v.streaming }];
    case 'files': {
      const part = filesPart(FILES_CASE[v.files] ?? 'album');
      return [v.unsent ? { ...part, unsent: UNSENT } : part];
    }
    default:
      return [
        v.state === 'error'
          ? {
              kind: 'tool',
              name: 'fetch',
              label: 'example.com/404',
              state: 'error',
              input: { url: 'https://example.com/404' },
              ms: 800,
              errorText: '抓取失败：HTTP 404',
              images: [],
            }
          : v.state === 'running'
            ? {
                kind: 'tool',
                name: 'fetch',
                label: 'example.com/slow',
                state: 'running',
                input: { url: 'https://example.com/slow' },
                images: [],
              }
            : {
                kind: 'tool',
                name: 'fetch',
                label: 'example.com/m42 · 猎户座大星云 M42',
                state: 'ok',
                input: { url: 'https://example.com/m42' },
                ms: 1500,
                outText: '# 猎户座大星云\n\n距离地球约 1344 光年，冬天能用肉眼看到。',
                chars: 4210,
                truncated: true,
                images: v.image ? [pic(320, 40, 160, 100)] : [],
              },
      ];
  }
}

/** 文件块的各种样子：这一组是哪一种（相册、单独的一个、一组文件） */
const GROUP_KIND: Record<string, string> = {
  album: 'album',
  image: 'single',
  video: 'single',
  audio: 'single',
  doc: 'single',
  docs: 'documents',
  gone: 'album',
};

/** 用法的几行：只写 parts 里的这一种块 */
function partsUsage(v: PartsValues): string {
  const lines: Record<string, string[]> = {
    text: ["{ kind: 'text', text },"],
    image: ['{', "  kind: 'image',", '  info,', '  name,', '},'],
    think: ['{', "  kind: 'think',", '  text,', '  sec: 3,', `  streaming: ${v.streaming},`, '},'],
    tool: [
      '{',
      "  kind: 'tool',",
      '  name,',
      '  label,',
      `  state: '${v.state}',`,
      '  input,',
      ...(v.state === 'ok'
        ? ['  ms: 1500,', '  outText,', '  chars,', `  images: ${v.image ? '[info]' : '[]'},`]
        : v.state === 'error'
          ? ['  ms: 800,', '  errorText,', '  images: [],']
          : ['  images: [],']),
      '},',
    ],
    files: [
      '{',
      "  kind: 'files',",
      '  groups: [',
      '    {',
      `      kind: '${GROUP_KIND[v.files] ?? 'album'}',`,
      `      files${GROUP_KIND[v.files] === 'single' ? ': [file]' : ''},`,
      '    },',
      '  ],',
      '  caption,',
      ...(v.unsent ? ['  unsent: [line],'] : []),
      ...(v.files === 'gone' ? ['  // 没有 src：画成「未保存」'] : []),
      '},',
    ],
  };
  return [
    'const parts: ChatPart[] = [',
    ...(lines[v.block] ?? lines.tool!).map((l) => `  ${l}`),
    '];',
  ].join('\n');
}

const fold = '.ll-steps > summary';

export const bubblePartsPage = definePage({
  zoom: 1.4,
  controls,
  stageHeight: 580,
  preset: 'block',
  blurb: '文字、图片、思考、工具调用、发出的文件',
  related: ['bubble', 'typed', 'markdown'],
  script: [
    { wait: 800, to: { sel: fold } },
    { wait: 700, click: true },
    { wait: 1300 },
    { wait: 700, click: true },
    { wait: 900, set: { state: 'error' } },
    { wait: 1100, set: { state: 'ok', block: 'think' } },
    { wait: 800, to: { sel: fold } },
    { wait: 700, click: true },
    { wait: 1300 },
    { wait: 700, click: true },
    { wait: 800, set: { streaming: true } },
    { wait: 1100, set: { streaming: false, block: 'image' }, to: 'away' },
    { wait: 1300, set: { block: 'files' } },
    { wait: 1300, set: { files: 'gone' } },
    { wait: 1100, set: { files: 'album', block: 'text' } },
    { wait: 900, set: { block: 'tool' } },
  ],
  Stage: ({ v }) => (
    <ChatMentions value={{ name: '洛璃', wakeWords: ['nori'] }}>
      <div
        className="sc-chat-col sp-bubble"
        data-demo="parts-stage"
        data-block={v.block}
        style={{ height: BOX_HEIGHT[BLOCKS.find((b) => b === v.block) ?? 'tool'] }}
      >
        <ChatBubble
          key={v.block === 'files' ? `files-${v.files}` : v.block}
          role="assistant"
          side="start"
          name="洛璃"
          at={new Date(2026, 11, 8, 11, 20)}
          parts={partsOf(v)}
          abortMark="（已中止）"
          isNew={false}
        />
      </div>
    </ChatMentions>
  ),
  imports: () => `import type { ChatPart } from '@luoli/ui/chat';`,
  usage: partsUsage,
  styles: ['@luoli/ui/styles.css', '@luoli/ui/chat.css'],
  tables: [
    named(
      'text',
      propsTable<Extract<ChatPart, { kind: 'text' }>>([
        { name: 'kind', type: `'text'` },
        { name: 'text', type: 'string' },
      ]),
    ),
    named(
      'image',
      propsTable<Extract<ChatPart, { kind: 'image' }>>([
        { name: 'kind', type: `'image'` },
        { name: 'info', type: 'ChatImage | null | undefined' },
        { name: 'name', type: 'string' },
        { name: 'sticker', type: 'boolean' },
      ]),
    ),
    named(
      'think',
      propsTable<Extract<ChatPart, { kind: 'think' }>>([
        { name: 'kind', type: `'think'` },
        { name: 'text', type: 'string' },
        { name: 'sec', type: 'number' },
        { name: 'streaming', type: 'boolean' },
      ]),
    ),
    named(
      'files',
      propsTable<Extract<ChatPart, { kind: 'files' }>>([
        { name: 'kind', type: `'files'` },
        { name: 'groups', type: 'ChatFileGroup[]' },
        { name: 'caption', type: 'string' },
        { name: 'unsent', type: 'string[]' },
      ]),
    ),
    named(
      'ChatFileGroup',
      propsTable<ChatFileGroup>([
        { name: 'kind', type: `'album' | 'documents' | 'audio' | 'single'` },
        { name: 'files', type: 'ChatFile[]' },
      ]),
    ),
    named(
      'ChatFile',
      propsTable<ChatFile>([
        { name: 'kind', type: 'ChatFileKind' },
        { name: 'name', type: 'string' },
        { name: 'meta', type: 'string' },
        { name: 'src', type: 'string' },
        { name: 'download', type: 'string' },
        { name: 'poster', type: 'string' },
        { name: 'width', type: 'number' },
        { name: 'height', type: 'number' },
        { name: 'durationMs', type: 'number' },
      ]),
    ),
    named(
      'tool',
      propsTable<Extract<ChatPart, { kind: 'tool' }>>([
        { name: 'kind', type: `'tool'` },
        { name: 'name', type: 'string' },
        { name: 'label', type: 'string' },
        { name: 'state', type: `'running' | 'ok' | 'error'` },
        { name: 'input', type: 'unknown' },
        { name: 'ms', type: 'number' },
        { name: 'outText', type: 'string' },
        { name: 'chars', type: 'number' },
        { name: 'truncated', type: 'boolean' },
        { name: 'images', type: '(ChatImage | null | undefined)[]' },
        { name: 'errorText', type: 'string' },
        { name: 'skipped', type: 'boolean' },
      ]),
    ),
  ],
});
