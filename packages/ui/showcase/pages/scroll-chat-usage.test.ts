import { describe, expect, it } from 'vitest';
import { bubbleUsage } from './bubble';
import type { BubbleValues } from './bubble';
import { partsUsage } from './bubble-parts';
import type { PartsValues } from './bubble-parts';
import { glidePage, glideUsage } from './glide';
import type { GlideValues } from './glide';
import { LINE_MAX, lineWidth } from './jsx';
import { markdownUsage } from './markdown';
import type { MarkdownValues } from './markdown';
import { paneUsage } from './pane';
import type { PaneValues } from './pane';
import { skyUsage } from './sky';
import { typedUsage } from './typed';
import { typingUsage } from './typing';
import type { TypingValues } from './typing';
import { vlogUsage } from './vlog';
import type { VlogValues } from './vlog';
import { wheelUsage } from './wheel';
import type { WheelValues } from './wheel';

/* 「滚动」「聊天内容」「特效」这几类各页的用法代码：和默认值一样的不写，改了的才出现；每一行都放得进预览右边那一栏 */
const wide = (usage: string) => usage.split('\n').filter((l) => lineWidth(l) > LINE_MAX);

describe('窗格的用法', () => {
  const base: PaneValues = { top: 'bar', bottom: true, amount: 'many', scroll: 0 };
  it('默认值：有浮动栏、有输入框，传 top 和 bottom；滚动区带 ll-pane-sc；有标题所以写明须设置标题栏的高度', () => {
    const usage = paneUsage(base);
    expect(usage).toContain('top={<SessionBar />}');
    expect(usage).toContain('bottom={<Composer />}');
    expect(usage).toContain('className="ll-pane-sc"');
    expect(usage).toContain('--ll-pane-head');
  });
  it('顶部只有标题：不传 top，仍须设置标题栏的高度；什么都没有：连这一句也没有', () => {
    const title = paneUsage({ ...base, top: 'title' });
    expect(title).not.toContain('top=');
    expect(title).toContain('--ll-pane-head');
    expect(paneUsage({ ...base, top: 'none' })).not.toContain('--ll-pane-head');
  });
  it('没有输入框：不传 bottom；两样都没有：一个 <Pane> 不带属性', () => {
    expect(paneUsage({ ...base, bottom: false })).not.toContain('bottom=');
    const bare = paneUsage({ ...base, top: 'none', bottom: false });
    expect(bare.split('\n')[0]).toBe('<Pane>');
  });
  it('内容的多少、滚动的位置是舞台和演示的事，不进用法', () => {
    expect(paneUsage({ ...base, amount: 'few', scroll: 80 })).toBe(paneUsage(base));
  });
  it('每一种组合都放得进那一栏', () => {
    for (const top of ['none', 'title', 'bar'])
      for (const bottom of [false, true])
        expect(wide(paneUsage({ ...base, top, bottom }))).toEqual([]);
  });
});

describe('逐字输出的用法', () => {
  it('直接用 Typed：streamId、text、streaming、lingerUntil；放得进那一栏', () => {
    const usage = typedUsage();
    expect(usage).toContain('<Typed');
    for (const k of ['streamId', 'text', 'streaming', 'lingerUntil']) expect(usage).toContain(k);
    expect(wide(usage)).toEqual([]);
  });
});

describe('背景星空的用法', () => {
  it('默认是没停住：只有 start（narrow 是函数、lowPower 是布尔值）；停住了才多一行 hold(true)', () => {
    expect(skyUsage({ hold: false })).toContain('narrow: () => narrow,');
    expect(skyUsage({ hold: false })).not.toContain('hold');
    expect(skyUsage({ hold: true })).toContain('sky.hold(true);');
  });
  it('每一种都放得进那一栏', () => {
    for (const hold of [false, true]) expect(wide(skyUsage({ hold }))).toEqual([]);
  });
});

describe('长列表的用法', () => {
  const base: VlogValues = {
    rows: 200,
    live: false,
    notice: false,
    align: false,
    conv: 'a',
    added: 0,
    up: 0,
    jump: 0,
  };
  it('行数写在注释里；读屏播报、顶部提示、贴底排开了才传', () => {
    const usage = vlogUsage(base);
    expect(usage).toContain('// items 共 200 条');
    expect(usage).not.toContain('live');
    expect(usage).not.toContain('topNotice');
    expect(usage).not.toContain('bottomAlign');
    const on = vlogUsage({ ...base, live: true, notice: true, align: true });
    expect(on).toContain('live');
    expect(on).toContain('topNotice=');
    expect(on).toContain('bottomAlign');
  });
  it('演示用的会话、新增、上翻、回到最新不进用法', () => {
    expect(vlogUsage({ ...base, conv: 'b', added: 6, up: 2, jump: 1 })).toBe(vlogUsage(base));
  });
  it('每一种组合都放得进那一栏', () => {
    for (const live of [false, true])
      for (const notice of [false, true])
        for (const align of [false, true])
          expect(wide(vlogUsage({ ...base, live, notice, align }))).toEqual([]);
  });
});

describe('悬停高亮的用法', () => {
  it('列表行用 .ll-row；菜单项自己加 ll-glide-item，选择器跟着换；引入跟着用到的行', () => {
    const row = glideUsage({ rows: 5, kind: 'row' });
    expect(row).toContain(">('.ll-row')");
    expect(row).toContain('<RowButton');
    const menu = glideUsage({ rows: 5, kind: 'menu' });
    expect(menu).toContain(">('.ll-glide-item')");
    expect(menu).toContain('<button');
    expect(menu).not.toContain('RowButton');
  });
  it('只有列表行用到 RowButton，引入里才有它；泛型写列表元素的类型，列表的 ref 直接传 g.list', () => {
    expect(glidePage.imports({ rows: 5, kind: 'row' })).toContain('RowButton');
    expect(glidePage.imports({ rows: 5, kind: 'menu' })).not.toContain('RowButton');
    const usage = glideUsage({ rows: 5, kind: 'row' });
    expect(usage).toContain('useGlide<\n  HTMLDivElement\n>');
    expect(usage).toContain('<div ref={g.list}>');
    expect(usage).not.toContain('.current');
  });
  it('行数是舞台的事，不进用法；两种都写明形变前调 hideGlides', () => {
    const base: GlideValues = { rows: 5, kind: 'row' };
    expect(glideUsage({ ...base, rows: 3 })).toBe(glideUsage(base));
    for (const kind of ['row', 'menu']) {
      const usage = glideUsage({ ...base, kind });
      expect(usage).toContain('hideGlides();');
      expect(wide(usage)).toEqual([]);
    }
  });
});

describe('滚轮缓动的用法', () => {
  const base: WheelValues = { ease: true, edge: 'contain', notch: 0 };
  it('装一次、移除时调返回的函数；滚到头停在这里才给滚动区写 overscrollBehavior（写在元素的样式里，贴进 .tsx 能过类型检查）', () => {
    const usage = wheelUsage(base);
    expect(usage).toContain('installWheel();');
    expect(usage).toContain('// 移除');
    expect(usage).toContain('off();');
    expect(usage).toContain("overscrollBehavior: 'contain',");
    expect(usage).toContain('style={contain}');
    expect(usage).not.toContain('overscroll-behavior');
    const auto = wheelUsage({ ...base, edge: 'auto' });
    expect(auto).not.toContain('overscroll');
    expect(auto).not.toContain('style=');
    expect(auto).toContain('<div className="ll-scrollbar">');
  });
  it('缓动开关、滚动格数是舞台和演示的事，不进用法', () => {
    expect(wheelUsage({ ...base, ease: false, notch: 3 })).toBe(wheelUsage(base));
  });
  it('每一种都放得进那一栏', () => {
    for (const edge of ['contain', 'auto']) expect(wide(wheelUsage({ ...base, edge }))).toEqual([]);
  });
});

describe('气泡的用法', () => {
  const base: BubbleValues = {
    role: 'assistant',
    side: 'start',
    name: '洛璃',
    time: '11:20',
    ended: 'ok',
    reason: '请求失败（429）',
    blur: true,
  };
  it('默认值：不写 aborted、failed、failReason、glass；带 live 和 parts', () => {
    const usage = bubbleUsage(base);
    expect(usage).toContain('role="assistant"');
    expect(usage).toContain('// 外层须为纵向 flex');
    expect(usage).toContain('live={live}');
    expect(usage).toContain('parts={[');
    for (const k of ['aborted', 'failed', 'failReason', 'glass='])
      expect(usage).not.toContain(`\n  ${k}`);
  });
  it("名字、时间里有双引号时改写成 {'…'}，不破坏属性", () => {
    expect(bubbleUsage({ ...base, name: 'a"b' })).toContain("name={'a\"b'}");
    expect(bubbleUsage({ ...base, time: 'x"y' })).toContain("label={'x\"y'}");
  });
  it('已中止、出错各多一行；毛玻璃关掉才写 glass', () => {
    expect(bubbleUsage({ ...base, ended: 'aborted' })).toContain('\n  aborted\n');
    expect(bubbleUsage({ ...base, ended: 'failed' })).toContain('\n  failed\n');
    expect(bubbleUsage({ ...base, blur: false })).toContain('glass={{ blur: false }}');
  });
  it('出错的原因：出错并且写了原因才多一行 failReason；不是出错、原因是空的都不写', () => {
    expect(bubbleUsage({ ...base, ended: 'failed' })).toContain(
      '\n  failReason="请求失败（429）"\n',
    );
    expect(bubbleUsage({ ...base, ended: 'failed', reason: '  ' })).not.toContain('failReason');
    expect(bubbleUsage({ ...base, ended: 'aborted' })).not.toContain('failReason');
    expect(bubbleUsage(base)).not.toContain('failReason');
    expect(bubbleUsage({ ...base, ended: 'failed', reason: '说"不通"' })).toContain(
      'failReason={\'说"不通"\'}',
    );
  });
  it('每一种组合都放得进那一栏', () => {
    for (const ended of ['ok', 'aborted', 'failed'])
      for (const blur of [false, true])
        expect(wide(bubbleUsage({ ...base, ended, blur, name: '月亮不睡' }))).toEqual([]);
  });
});

describe('气泡里的块的用法', () => {
  const base: PartsValues = {
    block: 'tool',
    state: 'ok',
    streaming: false,
    image: false,
    files: 'album',
    unsent: false,
  };
  it('只写选中的那一种块', () => {
    expect(partsUsage({ ...base, block: 'text' })).toContain("kind: 'text'");
    expect(partsUsage({ ...base, block: 'image' })).toContain("kind: 'image'");
    expect(partsUsage({ ...base, block: 'think' })).toContain("kind: 'think'");
    expect(partsUsage({ ...base, block: 'files' })).toContain("kind: 'files'");
    const tool = partsUsage(base);
    expect(tool).toContain("kind: 'tool'");
    expect(tool).not.toContain("kind: 'think'");
  });
  it('工具的状态、结果带图、思考中跟着调节', () => {
    expect(partsUsage({ ...base, state: 'running' })).toContain("state: 'running'");
    expect(partsUsage({ ...base, state: 'error' })).toContain('errorText');
    expect(partsUsage({ ...base, image: true })).toContain('images: [info]');
    expect(partsUsage({ ...base, block: 'think', streaming: true })).toContain('streaming: true');
  });
  it('文件块：按选的样子写这一组是哪一种，没发出的、没保存的各多一行', () => {
    const files = (v: Partial<PartsValues>) => partsUsage({ ...base, block: 'files', ...v });
    expect(files({ files: 'album' })).toContain("kind: 'album'");
    expect(files({ files: 'video' })).toContain("kind: 'single'");
    expect(files({ files: 'video' })).toContain('files: [file]');
    expect(files({ files: 'docs' })).toContain("kind: 'documents'");
    expect(files({})).not.toContain('unsent');
    expect(files({ unsent: true })).toContain('unsent: [line]');
    expect(files({ files: 'gone' })).toContain('未保存');
    expect(files({})).not.toContain('未保存');
  });
  it('每一种组合都放得进那一栏', () => {
    for (const block of ['text', 'image', 'think', 'tool', 'files'])
      for (const state of ['ok', 'running', 'error'])
        expect(wide(partsUsage({ ...base, block, state, image: true }))).toEqual([]);
    for (const files of ['album', 'image', 'video', 'audio', 'doc', 'docs', 'gone'])
      expect(wide(partsUsage({ ...base, block: 'files', files, unsent: true }))).toEqual([]);
  });
});

describe('Markdown 和高亮的用法', () => {
  const base: MarkdownValues = { text: '正文', hits: true };
  it('提到她开着：两个都传 hits；关着：Markdown 不传（默认关），Hl 写 hits={false}（必传）；写明根上须放 ChatMentions', () => {
    const on = markdownUsage(base);
    expect(on).toContain('<Markdown text={text} hits />');
    expect(on).toContain('<Hl text={line} hits />');
    expect(on).toContain('ChatMentions');
    const off = markdownUsage({ ...base, hits: false });
    expect(off).toContain('<Markdown text={text} />');
    expect(off).toContain('<Hl text={line} hits={false} />');
  });
  it('内容是演示的事，不进用法；放得进那一栏', () => {
    expect(markdownUsage({ ...base, text: '别的内容' })).toBe(markdownUsage(base));
    expect(wide(markdownUsage(base))).toEqual([]);
  });
});

describe('打字的三个点的用法', () => {
  const base: TypingValues = { role: 'assistant', side: 'start', name: '洛璃', label: '正在回复' };
  it('角色是助手、文字是「正在回复」时不写', () => {
    const usage = typingUsage(base);
    expect(usage).toContain('// 外层须为纵向 flex');
    expect(usage).not.toContain('role=');
    expect(usage).not.toContain('label=');
    expect(usage).toContain('side="start"');
    expect(usage).toContain('name="洛璃"');
  });
  it("名字、文字里有双引号时改写成 {'…'}", () => {
    expect(typingUsage({ ...base, name: 'a"b', label: 'x"y' })).toContain("name={'a\"b'}");
    expect(typingUsage({ ...base, label: 'x"y' })).toContain("label={'x\"y'}");
  });
  it('改了的才写', () => {
    const usage = typingUsage({ ...base, role: 'other', label: '输入中' });
    expect(usage).toContain('role="other"');
    expect(usage).toContain('label="输入中"');
  });
  it('每一种组合都放得进那一栏', () => {
    for (const role of ['assistant', 'other', 'self'])
      expect(wide(typingUsage({ ...base, role, label: '输入中' }))).toEqual([]);
  });
});
