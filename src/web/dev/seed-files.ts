import { uid } from '@luoli/ui/util';
import type { Part, ToolResultInfo } from '../model/types';
import type { SentFile, SentFileGroup, SentFilesUi } from '../../server/types';
import { WEB_AUTHOR } from './demo-state';
import { mockServer as server } from './mock-server';
import { mockTitleOf } from './tool-titles';

/* 她发出的文件（发送文件的两个工具，ADR-0024）的模拟数据：真实的 SentFilesUi 形状，放在工具结果的 ui 里。
   - 网页会话「发送文件（对话）」：文件都在（file 是 luoli-file: 地址；取文件的模拟接口在 dev/files-plugin.ts：
     图片是现画的渐变、PDF 等是一小段文字、视频和音频是 dev/media/ 里的小文件）；
   - Telegram 群「发送文件（群）」：文件发出以后已经删了（没有 file），画成「未保存」的卡片；
   - 另外给模拟的对话接口（mock-chat.ts，消息里写「发文件」等字眼）和模拟 bot（bot.ts 的剧本）取同样的数据：sentCase()。
   放在最旧的几个会话里（不挤占列表顶上的位置），在会话列表里往下找「发送文件」。 */
const MIN = 60e3;
const DAY = 24 * 60 * MIN;
const KB = 1024;
const MB = 1024 * KB;

/* ---------- 文件 ---------- */
const stored = (name: string) => `luoli-file:${name}`;
const image = (
  name: string,
  h1: number,
  h2: number,
  size: string,
  w = 1280,
  h = 960,
): SentFile => ({
  kind: 'image',
  name,
  mediaType: 'image/jpeg',
  format: 'JPEG',
  bytes: 600 * KB,
  size,
  width: w,
  height: h,
  send: 'photo',
  file: stored(`mock-img-${h1}-${h2}-${w}x${h}.svg`),
});
const clip = (name = '日落.mp4', w = 640, h = 360, duration = 8): SentFile => ({
  kind: 'video',
  name,
  mediaType: 'video/mp4',
  format: 'MP4',
  bytes: 4.6 * MB,
  size: '4.6 MB',
  width: w,
  height: h,
  duration,
  send: 'video',
  file: stored('mock-clip.mp4'),
});
const tone = (name = '晚安曲.mp3'): SentFile => ({
  kind: 'audio',
  name,
  mediaType: 'audio/mpeg',
  format: 'MP3',
  bytes: 33 * KB,
  size: '33 KB',
  send: 'audio',
  file: stored('mock-tone.mp3'),
});
const doc = (
  name: string,
  format: string,
  size: string,
  mediaType = 'application/pdf',
  kind: SentFile['kind'] = 'document',
): SentFile => ({
  kind,
  name,
  mediaType,
  format,
  bytes: 2 * MB,
  size,
  send: 'document',
  file: stored(`mock-doc-${uid('d').slice(-6)}.txt`),
});
const pdf = (name = '产品说明书.pdf') => doc(name, 'PDF', '2.4 MB');
const md = (name = '方案.md') => doc(name, 'Markdown', '3.2 KB', 'text/markdown');
const csv = (name = '数据.csv') => doc(name, 'CSV', '860 B', 'text/csv');
const zip = (name = '素材.zip') => doc(name, 'ZIP', '18.2 MB', 'application/zip', 'archive');

/** 发出以后已经删了：没有 file */
const gone = (f: SentFile): SentFile => {
  const { file: _file, ...rest } = f;
  void _file;
  return rest;
};

const album = (files: SentFile[]): SentFileGroup => ({ kind: 'album', files });
const single = (f: SentFile): SentFileGroup => ({ kind: 'single', files: [f] });
const documents = (files: SentFile[]): SentFileGroup => ({ kind: 'documents', files });
const audio = (files: SentFile[]): SentFileGroup => ({ kind: 'audio', files });
const ui = (
  groups: SentFileGroup[],
  o: { caption?: string; failed?: SentFilesUi['failed'] } = {},
): SentFilesUi => ({
  type: 'luoli-sent-files',
  ...(o.caption ? { caption: o.caption } : {}),
  groups,
  failed: o.failed ?? [],
});

/* ---------- 各种情形 ---------- */
export type SentCaseName =
  | 'image'
  | 'album'
  | 'video'
  | 'audio'
  | 'audios'
  | 'doc'
  | 'texts'
  | 'misc'
  | 'two'
  | 'partial'
  | 'fail';

export interface SentCase {
  tool: 'send_file' | 'send_text_file';
  /** 工具的参数（给「此刻」、气泡展开时看） */
  input: unknown;
  /** 发出了文件的结果；全部失败的没有，错误说明在 error 里 */
  ui?: SentFilesUi;
  /** 全部失败：工具以错误结束，错误说明 */
  error?: string;
  /** 给界面看的一句话：文件名 */
  summary: string;
  /** 发出前说的话、发出后说的话 */
  before: string;
  after: string;
  /** 模拟的用户问的话 */
  ask: string;
  title: string;
}

const names = (fs: SentFile[]) =>
  fs.length > 4
    ? `${fs
        .slice(0, 3)
        .map((f) => f.name)
        .join('、')} 等 ${fs.length} 个`
    : fs.map((f) => f.name).join('、');
const flat = (u: SentFilesUi) => u.groups.flatMap((g) => g.files);
const urlsOf = (fs: SentFile[]) =>
  fs.map((f) => `https://example.com/${encodeURIComponent(f.name)}`);

function build(
  tool: SentCase['tool'],
  files: SentFilesUi,
  c: Pick<SentCase, 'before' | 'after' | 'ask' | 'title'>,
): SentCase {
  const all = flat(files);
  return {
    tool,
    input:
      tool === 'send_file'
        ? { urls: urlsOf(all), ...(files.caption ? { caption: files.caption } : {}) }
        : {
            files: all.map((f) => ({ name: f.name, content: '…' })),
            ...(files.caption ? { caption: files.caption } : {}),
          },
    ui: files,
    summary: names(all),
    ...c,
  };
}

/** 一种情形。gone：Telegram 会话里（文件发出就删，没有 file） */
export function sentCase(name: SentCaseName, o: { gone?: boolean } = {}): SentCase {
  const g = (f: SentFile) => (o.gone ? gone(f) : f);
  const gs = (fs: SentFile[]) => fs.map(g);
  switch (name) {
    case 'image':
      return build(
        'send_file',
        ui([single(g(image('cat.jpg', 28, 330, '612 KB')))], {
          caption: '这是上个月在阳台拍的，它那天心情不错',
        }),
        {
          ask: '把那张猫的照片发给我',
          before: '找到了，发给你',
          after: '需要的话我再找几张。',
          title: '一张图片，带说明文字',
        },
      );
    case 'album':
      return build(
        'send_file',
        ui(
          [
            album(
              gs([
                image('帐篷.jpg', 150, 190, '1.4 MB'),
                image('篝火.jpg', 18, 40, '980 KB', 960, 1280),
                clip(),
                image('星空.jpg', 235, 290, '1.1 MB'),
                image('合影.jpg', 330, 20, '1.6 MB'),
              ]),
            ),
          ],
          { caption: '露营第一天：搭帐篷、篝火，还有一段日落的视频' },
        ),
        {
          ask: '上周露营的照片和视频都发我一下',
          before: '好的，照片和视频都在这里。',
          after: '视频是用手机拍的，大概 8 秒。',
          title: '相册：4 张图片和 1 段视频，带说明文字',
        },
      );
    case 'video':
      return build('send_file', ui([single(g(clip('日落.mp4', 720, 1280, 12)))]), {
        ask: '那个日落的视频单独发我',
        before: '单独发这一段。',
        after: '有需要再叫我。',
        title: '一段竖着拍的 MP4 视频',
      });
    case 'audio':
      return build('send_file', ui([single(g(tone()))], { caption: '试听片段，钢琴独奏' }), {
        ask: '有没有适合睡前听的曲子？',
        before: '有一段轻柔的，发给你。',
        after: '喜欢的话我再找完整的。',
        title: '一段音频',
      });
    case 'audios':
      return build('send_file', ui([audio(gs([tone(), tone('午后小憩.mp3')]))]), {
        ask: '再来两首轻音乐',
        before: '这两首都很适合午后。',
        after: '想听别的风格也可以说。',
        title: '一组音频',
      });
    case 'misc':
      return build(
        'send_file',
        ui([
          documents(
            gs([
              doc('报告.docx', 'Word', '180 KB', 'application/msword'),
              doc('预算.xlsx', 'Excel', '64 KB', 'application/vnd.ms-excel'),
              doc('汇报.pptx', 'PowerPoint', '3.1 MB', 'application/vnd.ms-powerpoint'),
              zip(),
              doc('配置.json', 'JSON', '1.2 KB', 'application/json'),
            ]),
          ),
        ]),
        {
          ask: '把这几份资料一起发我',
          before: '资料都在这里。',
          after: '压缩包里是素材。',
          title: '一组文件：各种文档、压缩包（图标和颜色按类型）',
        },
      );
    case 'doc':
      return build('send_file', ui([single(g(pdf()))]), {
        ask: '把产品说明书给我',
        before: '说明书在这里。',
        after: '一共 12 页，第 8 页起是保养说明。',
        title: '一份 PDF',
      });
    case 'texts':
      return build('send_text_file', ui([documents(gs([md(), csv()]))]), {
        ask: '把方案整理成文件发我，数据也做成表格',
        before: '整理好了，方案是 Markdown，数据是 CSV。',
        after: '有要改的地方随时说。',
        title: '她写的两个文本文件（send_text_file）',
      });
    case 'two':
      return build(
        'send_file',
        ui(
          [
            album(
              gs([
                image('设计图一.png', 205, 260, '820 KB'),
                image('设计图二.png', 120, 170, '910 KB'),
                image('设计图三.png', 300, 350, '770 KB'),
              ]),
            ),
            documents(
              gs([pdf('合同.pdf'), doc('报价.xlsx', 'Excel', '64 KB', 'application/vnd.ms-excel')]),
            ),
          ],
          { caption: '三张设计图，以及合同和报价' },
        ),
        {
          ask: '把那三张设计图和合同、报价一起发我',
          before: '设计图、合同、报价都找到了。',
          after: '合同是扫描件，文件比较大。',
          title: '图片和文档分成两组，说明文字在第一组下面',
        },
      );
    case 'partial':
      return build(
        'send_file',
        ui([album(gs([image('a.jpg', 60, 100, '540 KB'), image('b.jpg', 270, 320, '480 KB')]))], {
          caption: '三张里取到的两张',
          failed: [{ url: 'https://example.com/x.jpg', reason: '下载失败（HTTP 404）' }],
        }),
        {
          ask: '把这三张图发我',
          before: '有一张没取到，其余的发给你。',
          after: '第三张的链接已经失效，需要的话请重新给我一个。',
          title: '部分失败：发出 2 张，1 个网址没取到',
        },
      );
    case 'fail':
      return {
        tool: 'send_file',
        input: { urls: ['https://example.com/x.jpg'] },
        error: '没有发出任何文件：https://example.com/x.jpg：下载失败（HTTP 404）',
        summary: 'example.com/x.jpg',
        before: '试一下。',
        after: '这张图的链接打不开，没有发出去。',
        ask: '再发一次那张图',
        title: '全部失败：照旧是工具那一行',
      };
  }
}

/** 工具的一次调用：真实的 part（output-available、带 ui 的 luoli-content，或 output-error）加给界面的结果信息 */
export function sentCall(
  callId: string,
  c: SentCase,
): { part: Part; info: ToolResultInfo; resultText: string } {
  const all = c.ui ? flat(c.ui) : [];
  const resultText = c.ui
    ? `已发送 ${all.length} 个文件：${all.map((f) => f.name).join('、')}${c.ui.failed.length ? `；${c.ui.failed.length} 个未发送` : ''}`
    : (c.error ?? '');
  const info: ToolResultInfo = {
    chars: resultText.length,
    truncated: false,
    ...mockTitleOf(c.tool),
    summary: c.summary,
    durationMs: c.ui ? 1280 : 640,
  };
  const part = (
    c.ui
      ? {
          type: `tool-${c.tool}`,
          toolCallId: callId,
          state: 'output-available',
          input: c.input,
          output: { type: 'luoli-content', parts: [{ type: 'text', text: resultText }], ui: c.ui },
        }
      : {
          type: `tool-${c.tool}`,
          toolCallId: callId,
          state: 'output-error',
          input: c.input,
          errorText: c.error,
        }
  ) as Part;
  return { part, info, resultText };
}

/* ---------- 写进模拟的服务 ---------- */
function reply(convId: string, at: number, c: SentCase) {
  const id = uid('call');
  const built = sentCall(id, c);
  return server.addMsg(convId, {
    role: 'assistant',
    parts: [{ type: 'text', text: c.before }, built.part, { type: 'text', text: c.after }],
    tools: { [id]: built.info },
    images: {},
    at,
    meta: { usage: { input: 2400, cacheRead: 1900, output: 90 } },
  })!;
}

const WEB_CASES: SentCaseName[] = [
  'image',
  'album',
  'video',
  'audio',
  'doc',
  'texts',
  'two',
  'partial',
  'fail',
];
/* Telegram 群里一次发出的文件只有这几种（发出就删：文件没有地址，面板显示「未保存」） */
const TG_CASES: SentCaseName[] = [
  'doc',
  'image',
  'video',
  'album',
  'texts',
  'audio',
  'misc',
  'audios',
];
const TG_ASKS: [number, string][] = [
  [1003, '把产品说明书发一下'],
  [1001, '洛璃，把那张猫的照片发群里'],
  [1001, '日落的视频呢'],
  [1002, '露营的照片也发一下'],
  [1002, '洛璃，把方案写成文件发出来'],
  [1004, '那首晚安曲发一下'],
  [1003, '把资料都发一下'],
  [1002, '再来两首轻音乐'],
];

/** 两个会话：网页会话里文件都在、Telegram 群里文件已经删了 */
export function seedFiles(
  now: number,
  /** seed.ts 的 U：写一条群友的消息（用户 id 对着演示里的人） */
  say: (convId: string, uidv: number, text: string, at: number) => unknown,
) {
  const web = server.addConv({
    platform: 'web',
    kind: 'web',
    title: '发送文件（对话）',
    at: now - 19 * DAY,
    id: 'c-files-web',
  }).id;
  server.addSeg(web, 'first', now - 19 * DAY, null);
  const t0 = now - 19 * DAY;
  WEB_CASES.forEach((name, i) => {
    const c = sentCase(name);
    server.addMsg(web, {
      role: 'user',
      author: { name: WEB_AUTHOR },
      parts: [{ type: 'text', text: c.ask }],
      at: t0 + i * 2 * MIN,
    });
    reply(web, t0 + i * 2 * MIN + 30e3, c);
  });
  // 「无网页对话」的数据档位会接着把网页会话去掉，这时它已经没有了：不当成出错
  server.markRead(web, 9999).catch(() => {});

  const tg = server.addConv({
    platform: 'telegram',
    kind: 'group',
    title: '发送文件（群）',
    chatId: '-1001288361888',
    at: now - 20 * DAY,
    id: 'c-files-tg',
  }).id;
  server.addSeg(tg, 'first', now - 20 * DAY, null);
  const t1 = now - 20 * DAY;
  TG_CASES.forEach((name, i) => {
    const [u, ask] = TG_ASKS[i]!;
    const c = sentCase(name, { gone: true });
    say(tg, u, ask, t1 + i * 2 * MIN);
    reply(tg, t1 + i * 2 * MIN + 40e3, c);
  });
  void server.markRead(tg, 9999);
}
