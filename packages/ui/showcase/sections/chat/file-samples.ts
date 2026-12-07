import type { ChatFile, ChatFileGroup, ChatPart } from '../../../src/chat';
import { pic } from './samples';

/* 「气泡里的块」页里她发出的文件（files 块）用的示例数据。
   不访问外网：图片是现画的渐变（data: 地址），视频、音频是 public/media 里的几秒小文件（clip.mp4 46 KB、clip-poster.jpg 5 KB、tone.mp3 33 KB），
   文档的下载地址是浏览器里的 data: 地址（点下载钮能存下一个演示用的小文本）。
   一行类型和大小（meta）、分组都是演示者写好的，库不算（和面板的做法一样：面板由核心服务给好）。 */
const MEDIA = `${import.meta.env.BASE_URL}media/`;
const text = (body: string) => `data:text/plain;charset=utf-8,${encodeURIComponent(body)}`;

const image = (name: string, h1: number, h2: number, meta: string, w = 1280, h = 960): ChatFile => {
  const { src } = pic(h1, h2, w, h);
  return { kind: 'image', name, meta, src, download: src, width: w, height: h };
};

/** 会动的图（动图照图片画）：一个来回移动的方块 */
const animation = (): ChatFile => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="100%" height="100%" fill="hsl(250 55% 30%)"/>' +
    '<rect y="70" width="60" height="60" rx="12" fill="hsl(40 90% 70%)"><animate attributeName="x" values="20;240;20" dur="2s" repeatCount="indefinite"/></rect></svg>';
  const src = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  return {
    kind: 'animation',
    name: '转圈.gif',
    meta: 'GIF · 1.8 MB',
    src,
    download: src,
    width: 320,
    height: 200,
  };
};

/** 视频：不带封面时，相册里的格子用视频自己的第一帧 */
const clip = (poster = false): ChatFile => ({
  kind: 'video',
  name: '日落.mp4',
  meta: 'MP4 · 4.6 MB',
  src: `${MEDIA}clip.mp4`,
  download: `${MEDIA}clip.mp4`,
  ...(poster ? { poster: `${MEDIA}clip-poster.jpg` } : {}),
  width: 640,
  height: 360,
  durationMs: 8000,
});

const tone = (): ChatFile => ({
  kind: 'audio',
  name: '晚安曲.mp3',
  meta: 'MP3 · 33 KB',
  src: `${MEDIA}tone.mp3`,
  download: `${MEDIA}tone.mp3`,
  durationMs: 5520,
});

const doc = (name: string, meta: string, kind: ChatFile['kind'] = 'document'): ChatFile => {
  const src = text(`演示用的文件：${name}\n`);
  return { kind, name, meta, src, download: src };
};

/** 没保存：去掉地址，名称、类型、大小还在 */
const gone = (f: ChatFile): ChatFile => {
  const { src: _s, download: _d, poster: _p, ...rest } = f;
  void _s;
  void _d;
  void _p;
  return rest;
};

export const FILE_SAMPLES = {
  cat: () => image('cat.jpg', 28, 330, 'JPEG · 612 KB'),
  tent: () => image('帐篷.jpg', 150, 190, 'JPEG · 1.4 MB'),
  fire: () => image('篝火.jpg', 18, 40, 'JPEG · 980 KB', 960, 1280),
  stars: () => image('星空.jpg', 235, 290, 'JPEG · 1.1 MB'),
  group: () => image('合影.jpg', 330, 20, 'JPEG · 1.6 MB'),
  clip,
  tone,
  animation,
  pdf: () => doc('产品说明书.pdf', 'PDF · 2.4 MB'),
  md: () => doc('方案.md', 'Markdown · 3.2 KB'),
  csv: () => doc('数据.csv', 'CSV · 860 B'),
  gone,
} as const;
const S = FILE_SAMPLES;

/** 相册：n 张（第三格是视频，别的是图片） */
export function album(n: number): ChatFile[] {
  const imgs = [S.tent, S.fire, S.stars, S.group, S.cat].map((f) => f());
  return Array.from({ length: n }, (_, i) => {
    if (i === 2) return S.clip();
    const base = imgs[i % imgs.length]!;
    return { ...base, name: `${i + 1}-${base.name}` };
  });
}

/** 示例的各种样子，都是 files 块的字段 */
type FilesPart = Extract<ChatPart, { kind: 'files' }>;
const one = (f: ChatFile): ChatFileGroup => ({ kind: 'single', files: [f] });
const parts = <K extends string>(p: Record<K, Omit<FilesPart, 'kind'>>) => p;
export const SAMPLE_PARTS = parts({
  image: { groups: [one(S.cat())], caption: '这是上个月在阳台拍的，它那天心情不错' },
  caption: {
    groups: [one(S.cat())],
    caption:
      '第 3 张拍于 10:30，“阳台”一角，@nori 看看，原图在 https://example.com/cat.jpg，备份在「https://example.com/b」。\n共 12 张，明天再发。',
  },
  animation: { groups: [one(S.animation())] },
  album: {
    groups: [{ kind: 'album', files: [S.tent(), S.fire(), S.clip(), S.stars(), S.group()] }],
    caption: '露营第一天：搭帐篷、篝火，还有一段日落的视频',
  },
  video: { groups: [one(S.clip(true))] },
  audio: { groups: [one(S.tone())], caption: '试听片段，钢琴独奏' },
  audios: {
    groups: [
      {
        kind: 'audio',
        files: [S.tone(), { ...S.tone(), name: '午后小憩.mp3', meta: 'MP3 · 41 KB' }],
      },
    ],
  },
  doc: { groups: [one(S.pdf())] },
  docs: { groups: [{ kind: 'documents', files: [S.md(), S.csv()] }] },
  mixed: {
    groups: [
      {
        kind: 'documents',
        files: [
          doc('报告.docx', 'Word · 180 KB'),
          doc('预算.xlsx', 'Excel · 64 KB'),
          doc('汇报.pptx', 'PowerPoint · 3.1 MB'),
          doc('素材.zip', 'ZIP · 18.2 MB', 'archive'),
          doc('配置.json', 'JSON · 1.2 KB'),
        ],
      },
    ],
  },
  twoGroups: {
    groups: [
      { kind: 'album', files: [S.tent(), S.fire(), S.stars()] },
      { kind: 'documents', files: [S.pdf()] },
    ],
    caption: '三张设计图，以及已签署的合同',
  },
  unsent: {
    groups: [{ kind: 'album', files: [S.tent(), S.stars()] }],
    caption: '三张里取到的两张',
    unsent: ['https://example.com/x.jpg：下载失败（HTTP 404）'],
  },
  goneDoc: { groups: [one(S.gone(S.pdf()))] },
  goneImage: { groups: [one(S.gone(S.cat()))], caption: '上个月在阳台拍的' },
  goneVideo: { groups: [one(S.gone(S.clip()))] },
  goneAlbum: {
    groups: [{ kind: 'album', files: [S.tent(), S.fire(), S.stars()].map(S.gone) }],
    caption: '露营第一天',
  },
  goneGroup: {
    groups: [
      {
        kind: 'documents',
        files: [
          S.gone(S.tone()),
          S.gone(S.csv()),
          S.gone(doc('素材.zip', 'ZIP · 18.2 MB', 'archive')),
        ],
      },
    ],
  },
});

export type SampleName = keyof typeof SAMPLE_PARTS;

/** 取一个示例，补上 kind */
export function filesPart(name: SampleName): FilesPart {
  return { kind: 'files', ...SAMPLE_PARTS[name] };
}
