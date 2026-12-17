import { describe, expect, it } from 'vitest';
import { buttonImports, buttonUsage } from './button';
import type { ButtonValues } from './button';
import { badgeText, badgeUsage } from './badge';
import type { BadgeValues } from './badge';
import { chevronUsage } from './chevron';
import { confirmUsage } from './confirm';
import type { ConfirmValues } from './confirm';
import { dotUsage, stateName } from './dot';
import { emptyUsage } from './empty';
import type { EmptyValues } from './empty';
import { fieldUsage } from './field';
import { listEditUsage } from './list-edit';
import type { ListEditValues } from './list-edit';
import type { FieldValues } from './field';
import { foldImports, foldUsage } from './fold';
import type { FoldValues } from './fold';
import { dustUsage } from './dust';
import { iconButtonImports, iconButtonUsage } from './icon-button';
import type { IconButtonValues } from './icon-button';
import { iconsImports, iconsUsage } from './icons';
import {
  arrayState,
  jsx,
  jsxOpen,
  LINE_MAX,
  lit,
  lineWidth,
  multilineLit,
  stateBlock,
  stateDecl,
  strAttr,
} from './jsx';
import { linkUsage } from './link';
import type { LinkValues } from './link';
import { noticeUsage } from './notice';
import type { NoticeValues } from './notice';
import { rollUsage } from './roll';
import type { RollValues } from './roll';
import { rowUsage } from './row';
import type { RowValues } from './row';
import { meterUsage } from './meter';
import { skeletonUsage } from './skeleton';
import type { SkeletonValues } from './skeleton';
import { smallImports, smallUsage } from './small';
import type { SmallValues } from './small';
import { segItems, segUsage, segValue } from './seg';
import type { SegValues } from './seg';
import { spinnerUsage } from './spinner';
import { statUsage } from './stat';
import type { StatValues } from './stat';
import { switchUsage } from './switch';
import type { SwitchValues } from './switch';
import { tabsUsage } from './tabs';
import type { TabsValues } from './tabs';
import { tagUsage } from './tag';

/* 三页的用法代码是各项当前值的函数：和默认值一样的属性不写，改了的才出现 */
const button: ButtonValues = {
  variant: 'soft',
  size: 'md',
  text: '发送',
  icon: 'none',
  pressed: false,
  disabled: false,
};

describe('按钮的用法', () => {
  it('全是默认值时只有 onClick 和文字', () => {
    expect(buttonUsage(button)).toBe('<Button\n  onClick={send}\n>\n  发送\n</Button>');
  });

  it('样式、尺寸不是默认值才写出来；开了按下保持多一个 pressed，禁用同理', () => {
    const lines = buttonUsage({
      ...button,
      variant: 'danger',
      size: 'lg',
      pressed: true,
      disabled: true,
    });
    expect(lines.split('\n').slice(0, 5)).toEqual([
      '<Button',
      '  variant="danger"',
      '  size="lg"',
      '  pressed',
      '  disabled',
    ]);
    expect(buttonUsage({ ...button, pressed: true })).toContain('  pressed\n');
    expect(buttonUsage({ ...button, pressed: false })).not.toContain('pressed');
  });

  it('文字空着时写「按钮」', () => {
    expect(buttonUsage({ ...button, text: '' })).toContain('\n  按钮\n');
  });

  it('图标在前：多一个 IconCheck 和它的引入；小箭头：多一个 Chevron 和它的引入', () => {
    const lead = { ...button, icon: 'lead' } as const;
    expect(buttonUsage(lead)).toContain('  <IconCheck />\n  发送');
    expect(buttonImports(lead)).toBe(
      `import { Button } from '@luoli/ui/controls';\nimport { IconCheck } from '@luoli/ui/icons';`,
    );
    const chev = { ...button, icon: 'chev' } as const;
    expect(buttonUsage(chev)).toContain('  发送\n  <Chevron dir="down" />\n</Button>');
    expect(buttonImports(chev)).toBe(`import { Button, Chevron } from '@luoli/ui/controls';`);
    expect(buttonImports(button)).toBe(`import { Button } from '@luoli/ui/controls';`);
  });
});

describe('能量槽的用法', () => {
  it('数值写成 0 到 1 的两位小数；危险色才写 tone', () => {
    expect(meterUsage({ value: 32, tone: 'normal', size: 'md' })).toBe(
      '<Meter\n  value={0.32}\n  label="今日额度"\n/>',
    );
    expect(meterUsage({ value: 100, tone: 'danger', size: 'md' })).toBe(
      '<Meter\n  value={1.00}\n  tone="danger"\n  label="今日额度"\n/>',
    );
    expect(meterUsage({ value: 50, tone: 'normal', size: 'xs' })).toContain('  size="xs"\n');
  });
});

describe('星尘的用法', () => {
  it('粒子数、速度、汇聚时长取调节里当前的值', () => {
    const usage = dustUsage({ n: 60, speed: 220, ms: 1200 });
    expect(usage).toContain('  n: 60,');
    expect(usage).toContain('  speed: 220,');
    expect(usage).toContain('await fx.assemble(rect, 1200);');
    expect(usage).toContain('fx.scatter(rect);');
  });
});

describe('图标按钮的用法', () => {
  const v: IconButtonValues = { icon: 'IconMin', size: 'md', pressed: false, disabled: false };
  it('aria-label 是图标的名字，处理函数名跟着图标；默认值的属性不写', () => {
    expect(iconButtonUsage(v)).toBe(
      '<IconButton\n  aria-label="缩小"\n  onClick={minimize}\n>\n  <IconMin />\n</IconButton>',
    );
    expect(iconButtonUsage({ ...v, icon: 'IconX' })).toContain('aria-label="关闭"');
    expect(iconButtonUsage({ ...v, icon: 'IconX' })).toContain('<IconX />');
  });
  it('按下保持、禁用才写出来；引入的图标跟着换', () => {
    const lines = iconButtonUsage({ ...v, pressed: true, disabled: true }).split('\n');
    expect(lines.slice(1, 4)).toEqual(['  aria-label="缩小"', '  pressed', '  disabled']);
    expect(iconButtonImports({ ...v, icon: 'IconSearch' })).toBe(
      `import { IconButton } from '@luoli/ui/controls';\nimport { IconSearch } from '@luoli/ui/icons';`,
    );
  });
});

describe('开关的用法', () => {
  const v: SwitchValues = { checked: false, text: '动画', boxed: 'none', disabled: false };
  it('有文字写 label，没有文字写 aria-label', () => {
    expect(switchUsage(v)).toBe(
      '<Switch\n  checked={motion}\n  onChange={setMotion}\n  label="动画"\n/>',
    );
    expect(switchUsage({ ...v, text: '' })).toContain('  aria-label="动画"');
    expect(switchUsage({ ...v, text: '' })).not.toContain('\n  label=');
  });
  it('带底写 boxed，lg 另写 size；禁用才写 disabled', () => {
    expect(switchUsage({ ...v, boxed: 'md' })).toContain('  boxed\n');
    expect(switchUsage({ ...v, boxed: 'md' })).not.toContain('size=');
    expect(switchUsage({ ...v, boxed: 'lg' })).toContain('  boxed\n  size="lg"\n');
    expect(switchUsage({ ...v, disabled: true })).toContain('  disabled\n');
  });
});

describe('分段选择的用法', () => {
  const v: SegValues = { value: 'on', count: '3' };
  it('三项是跟随系统、开、关；两项是开、关', () => {
    expect(segItems('3').map(([id]) => id)).toEqual(['system', 'on', 'off']);
    expect(segItems('2').map(([id]) => id)).toEqual(['on', 'off']);
  });
  it('当前项是状态的初值，items 照项数；两项里选着「跟随系统」时算「开」', () => {
    expect(segUsage(v)).toContain("useState('on')");
    /* 当前项是 off、system 时一行放不下，等号后面断开 */
    expect(
      segUsage({ ...v, value: 'off' })
        .split('\n')
        .slice(0, 2),
    ).toEqual(['const [v, setV] =', "  useState('off');"]);
    expect(segUsage(v)).toContain('  value={v}\n  onPick={setV}\n');
    expect(segUsage(v)).toContain("    ['system', '跟随系统'],");
    expect(segUsage({ value: 'system', count: '2' })).toContain("useState('on')");
    expect(segUsage({ value: 'system', count: '2' })).not.toContain("['system'");
    expect(segValue({ value: 'system', count: '2' })).toBe('on');
    expect(segValue({ value: 'off', count: '2' })).toBe('off');
  });
});

describe('两步确认的用法', () => {
  const v: ConfirmValues = {
    variant: 'soft',
    text: '恢复默认布局',
    armedLabel: '再点一次',
    timeout: 3000,
  };
  it('全是默认值时只有 onConfirm 和文字', () => {
    expect(confirmUsage(v)).toBe(
      '<ConfirmButton\n  onConfirm={reset}\n>\n  恢复默认布局\n</ConfirmButton>',
    );
  });
  it('样式、确认文字、时限不是默认值才写出来', () => {
    const lines = confirmUsage({
      variant: 'ghost',
      text: '清除',
      armedLabel: '再点一次清除',
      timeout: 5000,
    });
    expect(lines).toContain('  variant="ghost"\n  onConfirm={reset}\n');
    expect(lines).toContain('  armedLabel="再点一次清除"\n  timeout={5000}\n>');
  });
});

describe('标签的用法', () => {
  it('全是默认值时只有文字；改了的属性才写', () => {
    const v = { kind: 'tag', tone: 'default', size: 'sm', text: '未设置' } as const;
    expect(tagUsage(v)).toBe('<Tag>未设置</Tag>');
    expect(tagUsage({ ...v, tone: 'accent' })).toBe('<Tag tone="accent">未设置</Tag>');
    expect(tagUsage({ ...v, tone: 'state' })).toBe('<Tag tone="state">未设置</Tag>');
    /* 一行写不下（预览右边那一栏窄）就一个属性一行 */
    expect(tagUsage({ ...v, tone: 'accent', size: 'md', text: '未保存' })).toBe(
      '<Tag\n  tone="accent"\n  size="md"\n>\n  未保存\n</Tag>',
    );
    expect(tagUsage({ ...v, tone: 'part', text: '今日概况' })).toContain('hue="#5eead4"');
    expect(tagUsage({ ...v, text: '' })).toBe('<Tag>标签</Tag>');
  });
  it('代码标签只有文字，没有文字写 fetch', () => {
    const v = { kind: 'code', tone: 'default', size: 'sm', text: 'web_search' } as const;
    expect(tagUsage(v)).toBe('<Code>web_search</Code>');
    expect(tagUsage({ ...v, text: '' })).toBe('<Code>fetch</Code>');
  });
});

describe('数字徽标的用法', () => {
  const v: BadgeValues = { tone: 'star', n: 3 };
  it('超过 99 写 99+，0 是空的徽标；色调是 star 时不写', () => {
    expect(badgeText(3)).toBe('3');
    expect(badgeText(99)).toBe('99');
    expect(badgeText(100)).toBe('99+');
    expect(badgeText(0)).toBe('');
    expect(badgeUsage(v)).toBe('<Badge>3</Badge>');
    expect(badgeUsage({ tone: 'accent', n: 120 })).toBe('<Badge tone="accent">99+</Badge>');
    expect(badgeUsage({ tone: 'state', n: 5 })).toBe('<Badge tone="state">5</Badge>');
    expect(badgeUsage({ tone: 'neutral', n: 0 })).toBe('<Badge tone="neutral" />');
    expect(badgeUsage({ tone: 'neutral', n: 12 })).toBe('<Badge tone="neutral">12</Badge>');
  });
});

describe('状态点的用法', () => {
  it('九个色调各对一个状态名（强调色的点面板里没有用到，写「强调色」）；默认色调不写 tone', () => {
    expect(dotUsage({ tone: 'default' })).toBe('<Dot /> 离线');
    expect(dotUsage({ tone: 'quote' })).toBe('<Dot tone="quote" /> 思考中');
    expect(dotUsage({ tone: 'state' })).toBe('<Dot tone="state" /> 等待合并');
    const tones = [
      'default',
      'accent',
      'state',
      'quote',
      'star',
      'tool',
      'warning',
      'danger',
      'ok',
    ];
    expect(new Set(tones.map(stateName)).size).toBe(9);
  });
});

describe('转圈的用法', () => {
  it('字号是起点（14）时不写 style；色调默认的不写', () => {
    expect(spinnerUsage({ tone: 'default', size: 14 })).toBe('<Spinner /> 正在请求…');
    expect(spinnerUsage({ tone: 'accent', size: 20 })).toBe(
      '<Spinner\n  tone="accent"\n  style={{ fontSize: 20 }}\n/> 正在请求…',
    );
    expect(spinnerUsage({ tone: 'state', size: 14 })).toBe('<Spinner tone="state" /> 正在请求…');
    expect(spinnerUsage({ tone: 'default', size: 24 })).toBe(
      '<Spinner\n  style={{ fontSize: 24 }}\n/> 正在请求…',
    );
  });
});

describe('小箭头的用法', () => {
  it('自动是放在带 aria-expanded 的按钮里；指定方向直接写 dir', () => {
    expect(chevronUsage({ dir: 'auto' })).toBe(
      '<button\n  aria-expanded={open}\n  onClick={toggle}\n>\n  摘要\n  <Chevron />\n</button>',
    );
    expect(chevronUsage({ dir: 'left' })).toBe('<Chevron dir="left" />');
  });
});

describe('图标的用法', () => {
  it('大小、颜色写在外面套的那一层上；颜色默认的不写', () => {
    const v = { icon: 'IconCheck', size: 32, color: 'fg' };
    expect(iconsUsage(v)).toBe('<span style={{ fontSize: 32 }}>\n  <IconCheck />\n</span>');
    expect(iconsUsage({ ...v, icon: 'Star4', color: 'star' })).toBe(
      "<span style={{\n  fontSize: 32,\n  color: 'var(--ll-star)',\n}}>\n  <Star4 />\n</span>",
    );
    expect(iconsImports({ ...v, icon: 'IconX' })).toBe(`import { IconX } from '@luoli/ui/icons';`);
  });
});

describe('JSX 的写法（预览右边那一栏窄）', () => {
  it('一行写得下就一行', () => {
    expect(jsx('Tag', [], '标签')).toBe('<Tag>标签</Tag>');
    expect(jsx('Dot', ['tone="ok"'])).toBe('<Dot tone="ok" />');
  });
  it('写不下就一个属性一行；有子内容时子内容另起一行', () => {
    const attrs = ['variant="soft"', 'tone="accent"', 'size="md"'];
    expect(jsx('Tag', attrs, '未保存')).toBe(
      '<Tag\n  variant="soft"\n  tone="accent"\n  size="md"\n>\n  未保存\n</Tag>',
    );
    expect(jsx('Spinner', ['tone="accent"', 'style={{ fontSize: 20 }}'])).toBe(
      '<Spinner\n  tone="accent"\n  style={{ fontSize: 20 }}\n/>',
    );
  });
  it('中日韩的字按 1.7 算宽；刚好放得下的一行', () => {
    expect(lineWidth('abc')).toBe(3);
    expect(lineWidth('未设置')).toBeCloseTo(5.1);
    expect(jsx('Tag', [], 'x'.repeat(LINE_MAX - 11))).toBe(
      `<Tag>${'x'.repeat(LINE_MAX - 11)}</Tag>`,
    );
  });
  it('没有属性、子内容又很长时：开闭标签各一行', () => {
    const long = 'x'.repeat(LINE_MAX);
    expect(jsx('Tag', [], long)).toBe(`<Tag>\n  ${long}\n</Tag>`);
  });
});

describe('提示条的用法', () => {
  const v: NoticeValues = { tone: 'normal', size: 'sm', text: '连接中断', button: false };
  it('role="status" 总是写；色调默认、尺寸 sm 的不写', () => {
    expect(noticeUsage(v)).toBe('<Notice role="status">\n  连接中断\n</Notice>');
    expect(noticeUsage({ ...v, tone: 'danger', size: 'lg' })).toContain('tone="danger"');
    expect(noticeUsage({ ...v, size: 'lg' })).toContain('size="lg"');
  });
  it('带按钮时按钮的尺寸跟着提示条：sm 配 xs，lg 配 md', () => {
    expect(noticeUsage({ ...v, button: true })).toContain('<Button size="xs">重试</Button>');
    expect(noticeUsage({ ...v, size: 'lg', button: true })).toContain(
      '<Button size="md">重试</Button>',
    );
  });
});

describe('空状态的用法', () => {
  const v: EmptyValues = { title: '加载中…', text: '', flat: false, action: false };
  it('没有说明时自闭合；标题、说明都没有时写「暂无内容」', () => {
    expect(emptyUsage(v)).toBe('<Empty title="加载中…" />');
    expect(emptyUsage({ ...v, title: '' })).toBe('<Empty>\n  暂无内容\n</Empty>');
  });
  it('说明是里面的文字；flat、按钮才写出来', () => {
    const usage = emptyUsage({ ...v, text: '自动重连中', flat: true, action: true });
    expect(usage).toContain('  flat');
    expect(usage).toContain('  action={\n    <Button size="sm">\n      重试\n    </Button>\n  }');
    expect(usage).toContain('>\n  自动重连中\n</Empty>');
  });
});

describe('骨架条的用法', () => {
  const v: SkeletonValues = { shape: 'line', width: 100, height: 'auto' };
  it('线是三行：包在一个 div 里，第一行满宽不写 style，后两行写宽度；满宽时 div 不写 width', () => {
    const usage = skeletonUsage(v);
    expect(usage.startsWith("<div\n  style={{\n    display: 'grid',\n    gap: 10,\n  }}\n>")).toBe(
      true,
    );
    expect(usage).toContain("  <Skeleton />\n  <Skeleton\n    style={{ width: '86%' }}\n  />");
    expect(usage.match(/<Skeleton/g)?.length).toBe(3);
    expect(usage.endsWith('</div>')).toBe(true);
    expect(usage).not.toContain('shape=');
  });
  it('整体宽度不是 100% 时写在 div 上；加高时每一行写 height，有宽度的行 style 里一项一行', () => {
    expect(skeletonUsage({ ...v, width: 60 })).toContain("    width: '60%',\n  }}\n>");
    const tall = skeletonUsage({ ...v, height: 'tall' });
    expect(tall).toContain('  <Skeleton\n    style={{ height: 12 }}\n  />');
    expect(tall).toContain(
      "  <Skeleton\n    style={{\n      width: '86%',\n      height: 12,\n    }}\n  />",
    );
  });
  it('block 是一块：写 shape；宽、高改了的写在 style 里', () => {
    const block: SkeletonValues = { ...v, shape: 'block' };
    expect(skeletonUsage(block)).toBe('<Skeleton shape="block" />');
    expect(skeletonUsage({ ...block, width: 60 })).toContain("style={{ width: '60%' }}");
    expect(skeletonUsage({ ...block, height: 'tall' })).toContain('style={{ height: 120 }}');
    expect(skeletonUsage({ ...block, width: 60, height: 'tall' })).toContain(
      "  style={{\n    width: '60%',\n    height: 120,\n  }}",
    );
  });
});

describe('表单项的用法', () => {
  const v: FieldValues = { label: '动画', hint: '跟随系统，或固定为开、关', layout: 'column' };
  it('排法是竖排的不写 layout；提示没有时不写 hint', () => {
    expect(fieldUsage(v)).not.toContain('layout');
    expect(fieldUsage({ ...v, layout: 'row' })).toContain('  layout="row"');
    expect(fieldUsage({ ...v, hint: '' })).not.toContain('hint');
    expect(fieldUsage({ ...v, label: '' })).toContain('label="名称"');
  });
  it('里面是一个分段选择，名称同表单项的名称', () => {
    const usage = fieldUsage(v);
    expect(usage).toContain('  <Seg\n    label="动画"');
    expect(usage.endsWith('/>\n</Field>')).toBe(true);
  });
});

describe('链接的用法', () => {
  const v: LinkValues = { text: '文档', href: 'https://example.com/docs', variant: 'default' };
  it('variant 默认的不写；文字没有时写成地址', () => {
    expect(linkUsage(v)).not.toContain('variant');
    expect(linkUsage({ ...v, variant: 'auto' })).toContain('variant="auto"');
    expect(linkUsage({ ...v, text: '' })).toContain('>\n  https://example.com/docs\n</Link>');
  });
});

describe('统计格的用法', () => {
  const v: StatValues = {
    variant: 'tile',
    size: 'sm',
    label: '今天的回复',
    value: 128,
    unit: '次回复',
    meter: false,
  };
  it('默认样式不写 variant；没有能量槽时自闭合，数字放在 Roll 里', () => {
    expect(statUsage(v)).toBe('<Stat\n  label="今天的回复"\n  value={<Roll value={128} />}\n/>');
  });
  it('方格是大的才写 size="md"；hero、row 没有方格，不写', () => {
    expect(statUsage({ ...v, size: 'md' })).toContain('  size="md"');
    expect(statUsage({ ...v, size: 'sm' })).not.toContain('size=');
    expect(statUsage({ ...v, size: 'md', variant: 'hero' })).not.toContain('size=');
    expect(statUsage({ ...v, size: 'md', variant: 'row' })).not.toContain('size=');
  });
  it('hero 不写名称、写单位；row 不写单位', () => {
    const hero = statUsage({ ...v, variant: 'hero' });
    expect(hero).toContain('  variant="hero"');
    expect(hero).toContain('  unit="次回复"');
    expect(hero).not.toContain('label=');
    const row = statUsage({ ...v, variant: 'row' });
    expect(row).toContain('  label="今天的回复"');
    expect(row).not.toContain('unit=');
  });
  it('有能量槽时它是 Stat 里的子元素，数值对着 0 到 999', () => {
    expect(statUsage({ ...v, meter: true, value: 999 })).toContain(
      '>\n  <Meter\n    value={1.00}\n    label="今天的回复"\n  />\n</Stat>',
    );
  });
});

describe('数字滚动的用法', () => {
  const v: RollValues = { value: 1280, format: 'thousands' };
  it('千分位是默认，不写 fmt', () => {
    expect(rollUsage(v)).toBe('<Roll value={1280} />');
  });
  it('整数、一位小数是一行的 fmt；百分比在前面多一个 pct 函数', () => {
    expect(rollUsage({ ...v, format: 'integer' })).toContain('fmt={(n) => n.toFixed(0)}');
    expect(rollUsage({ ...v, format: 'decimal' })).toContain('fmt={(n) => n.toFixed(1)}');
    const pct = rollUsage({ ...v, format: 'percent' });
    expect(pct.startsWith('const pct = (n: number) =>')).toBe(true);
    expect(pct).toContain('fmt={pct}');
  });
});

describe('折叠的用法', () => {
  const v: FoldValues = { title: '已结束（3）', open: false };
  it('开着没有是状态里的初值；头里是文字加小箭头', () => {
    expect(foldUsage(v)).toContain('useState(false)');
    expect(foldUsage({ ...v, open: true })).toContain('useState(true)');
    expect(foldUsage(v)).toContain('      已结束（3）\n      <Chevron />');
    expect(foldImports()).toContain('useState');
  });
});

describe('标签页的用法', () => {
  const v: TabsValues = { tab: 'base', variant: 'pill', size: 'md' };
  it('当前标签是状态里的初值；三个标签三个面板', () => {
    const usage = tabsUsage(v);
    expect(usage).toContain("useState('base')");
    expect(usage.match(/<Tab /g)?.length).toBe(3);
    expect(usage.match(/<TabPanel /g)?.length).toBe(3);
  });
  it('side 给 TabList 写 variant、给 Tabs 写 orientation；row 只写 variant；sm 给每个标签写 size', () => {
    const side = tabsUsage({ ...v, variant: 'side' });
    expect(side).toContain('orientation="vertical"');
    expect(side).toContain('  <TabList variant="side">');
    expect(tabsUsage({ ...v, variant: 'row' })).toContain('  <TabList variant="row">');
    expect(tabsUsage({ ...v, variant: 'row' })).not.toContain('orientation');
    expect(tabsUsage(v)).not.toContain('orientation');
    expect(tabsUsage(v)).not.toContain('variant');
    expect(tabsUsage({ ...v, size: 'sm' }).match(/size="sm"/g)?.length).toBe(3);
  });
});

describe('列表行的用法', () => {
  const v: RowValues = {
    root: 'button',
    lines: '2',
    acts: false,
    lead: true,
    sub: true,
    side: true,
    wrap: false,
    selected: 'a',
  };
  it('RowButton 有 onClick，Row 没有；没有的部分不写', () => {
    expect(rowUsage(v).startsWith('<RowButton\n')).toBe(true);
    expect(rowUsage(v)).toContain('  onClick={() => setCurrent(id)}');
    expect(rowUsage({ ...v, root: 'div' }).startsWith('<Row\n')).toBe(true);
    expect(rowUsage({ ...v, root: 'div' })).not.toContain('onClick');
    const bare = rowUsage({ ...v, lead: false, sub: false, side: false });
    expect(bare).not.toContain('lead=');
    expect(bare).not.toContain('sub=');
    expect(bare).not.toContain('side=');
    expect(rowUsage({ ...v, wrap: true })).toContain('  wrap\n');
  });
  it('一行的才写 lines；行尾的操作只有 Row 有', () => {
    expect(rowUsage(v)).not.toContain('lines');
    expect(rowUsage({ ...v, lines: '1' })).toContain('  lines={1}\n');
    expect(rowUsage({ ...v, acts: true })).not.toContain('actions');
    expect(rowUsage({ ...v, root: 'div', acts: true })).toContain('  actions={');
  });
});

describe('小件的用法', () => {
  it('每一样都有用法和引入；没有的值当第一样', () => {
    for (const which of ['pick', 'new', 'summary', 'fresh', 'queued']) {
      const v: SmallValues = { which };
      expect(smallUsage(v).length).toBeGreaterThan(0);
      expect(smallImports(v)).toContain('@luoli/ui/');
    }
    expect(smallUsage({ which: '没有' })).toBe(smallUsage({ which: 'pick' }));
  });
  it('用到哪个控件就引哪个', () => {
    expect(smallImports({ which: 'fresh' })).toBe(`import { Badge } from '@luoli/ui/controls';`);
    expect(smallImports({ which: 'summary' })).toBe(
      `import { Button, Chevron } from '@luoli/ui/controls';`,
    );
    expect(smallUsage({ which: 'queued' })).toBe('<Tag>排队中</Tag>');
  });
});

describe('JSX 的写法：缩进', () => {
  it('缩进以后放不下就换成一个属性一行，每一行都带缩进', () => {
    expect(jsx('Tab', ['value="base"'], '通用', 4)).toBe('    <Tab value="base">通用</Tab>');
    expect(jsx('Tab', ['value="base"', 'size="md"'], '通用', 4)).toBe(
      '    <Tab\n      value="base"\n      size="md"\n    >\n      通用\n    </Tab>',
    );
    expect(jsxOpen('TabList', ['variant="side"'], 2)).toEqual(['  <TabList variant="side">']);
    expect(jsxOpen('Tabs', ['value={tab}', 'onValueChange={setTab}'])).toEqual([
      '<Tabs',
      '  value={tab}',
      '  onValueChange={setTab}',
      '>',
    ]);
  });
});

describe('用法代码里的字符串和状态的写法', () => {
  it('lit：单引号字符串，转义反斜杠、单引号、换行', () => {
    expect(lit('洛璃')).toBe(`'洛璃'`);
    expect(lit(`it's`)).toBe(`'it\\'s'`);
    expect(lit('a\nb')).toBe(`'a\\nb'`);
    expect(lit('a\\b')).toBe(`'a\\\\b'`);
  });
  it('strAttr：平常写 name="值"；有双引号、换行时写成 name={\'…\'}', () => {
    expect(strAttr('placeholder', '助手名称')).toBe('placeholder="助手名称"');
    expect(strAttr('placeholder', '说"好"')).toBe(`placeholder={'说"好"'}`);
    expect(strAttr('placeholder', 'a\nb')).toBe(`placeholder={'a\\nb'}`);
  });
  it('stateDecl：一行放得下就一行，放不下在等号后面断开；setter 是 set 加首字母大写的名字', () => {
    expect(stateDecl('n', lit('a'))).toEqual([`const [n, setN] = useState('a');`]);
    expect(stateDecl('model', lit('demo-chat-fast'))).toEqual([
      `const [model, setModel] =`,
      `  useState('demo-chat-fast');`,
    ]);
    for (const l of stateDecl('text', lit('洛璃星空观测站')))
      expect(lineWidth(l)).toBeLessThanOrEqual(LINE_MAX);
  });
  it('stateDecl：断开以后还放不下，把初值单独放一行', () => {
    expect(stateDecl('text', lit('你是洛璃，一个群聊助手。'))).toEqual([
      'const [text, setText] =',
      '  useState(',
      `    '你是洛璃，一个群聊助手。'`,
      '  );',
    ]);
  });
  it('arrayState：一行放得下就一行，不然每项一行；空的带类型', () => {
    expect(arrayState('words', ['nori'])).toEqual([
      'const [words, setWords] =',
      `  useState(['nori']);`,
    ]);
    expect(arrayState('words', [])).toEqual([
      'const [words, setWords] =',
      '  useState<string[]>([]);',
    ]);
    expect(arrayState('tools', ['fetch', 'search', 'calc'])).toEqual([
      'const [tools, setTools] =',
      '  useState([',
      `    'fetch',`,
      `    'search',`,
      `    'calc',`,
      '  ]);',
    ]);
  });
  it('stateDecl 能带泛型参数', () => {
    expect(stateDecl('n', '1', 'number | null')).toEqual([
      `const [n, setN] =`,
      `  useState<number | null>(1);`,
    ]);
  });
  it('multilineLit：没有换行就是一个字符串；有换行一行一段、用加号连起来', () => {
    expect(multilineLit('一行')).toEqual([`'一行'`]);
    expect(multilineLit('甲\n乙\n丙')).toEqual([`'甲\\n' +`, `'乙\\n' +`, `'丙'`]);
  });
  it('stateBlock：初值占几行，等号后面另起一行，里面缩进', () => {
    expect(stateBlock('text', multilineLit('甲\n乙'))).toEqual([
      'const [text, setText] =',
      '  useState(',
      `    '甲\\n' +`,
      `    '乙'`,
      '  );',
    ]);
    expect(stateBlock('words', [`'nori',`, `'洛璃',`], '([', '])')).toEqual([
      'const [words, setWords] =',
      '  useState([',
      `    'nori',`,
      `    '洛璃',`,
      '  ]);',
    ]);
  });
});

describe('列表编辑的 rules', () => {
  const base: ListEditValues = {
    items: 'nori\n洛璃',
    placeholder: '唤醒词',
    max: 5,
    unique: true,
    caseSensitive: false,
    size: 'lg',
    disabled: false,
  };
  it('只有项数上限时一行；关掉禁止重复、打开区分大小写时一个一行；和默认值一样的不写', () => {
    expect(listEditUsage(base)).toContain('rules={{ max: 5 }}');
    const off = listEditUsage({ ...base, unique: false });
    expect(off).toContain('  rules={{\n    max: 5,\n    unique: false,\n  }}');
    const cs = listEditUsage({ ...base, caseSensitive: true });
    expect(cs).toContain('  rules={{\n    max: 5,\n    caseSensitive: true,\n  }}');
    expect(listEditUsage({ ...base, unique: false, caseSensitive: true })).toContain(
      '    unique: false,\n    caseSensitive: true,\n',
    );
  });
});
