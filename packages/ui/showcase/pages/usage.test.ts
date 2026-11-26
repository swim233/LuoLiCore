import { describe, expect, it } from 'vitest';
import { buttonImports, buttonUsage } from './button';
import type { ButtonValues } from './button';
import { badgeText, badgeUsage } from './badge';
import type { BadgeValues } from './badge';
import { chevronUsage } from './chevron';
import { confirmUsage } from './confirm';
import type { ConfirmValues } from './confirm';
import { dotUsage, stateName } from './dot';
import { dustUsage } from './dust';
import { iconButtonImports, iconButtonUsage } from './icon-button';
import type { IconButtonValues } from './icon-button';
import { iconsImports, iconsUsage } from './icons';
import { jsx, LINE_MAX, lineWidth } from './jsx';
import { meterUsage } from './meter';
import { segItems, segUsage, segValue } from './seg';
import type { SegValues } from './seg';
import { spinnerUsage } from './spinner';
import { switchUsage } from './switch';
import type { SwitchValues } from './switch';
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
    expect(meterUsage({ value: 32, tone: 'normal' })).toBe(
      '<Meter\n  value={0.32}\n  label="今日额度"\n/>',
    );
    expect(meterUsage({ value: 100, tone: 'danger' })).toBe(
      '<Meter\n  value={1.00}\n  tone="danger"\n  label="今日额度"\n/>',
    );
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
  const v: IconButtonValues = { icon: 'IconMin', pressed: false, disabled: false };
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
    const v = { variant: 'outline', tone: 'default', size: 'sm', text: '未设置' } as const;
    expect(tagUsage(v)).toBe('<Tag>未设置</Tag>');
    expect(tagUsage({ ...v, tone: 'accent' })).toBe('<Tag tone="accent">未设置</Tag>');
    /* 一行写不下（预览右边那一栏窄）就一个属性一行 */
    expect(tagUsage({ ...v, variant: 'soft', tone: 'accent', size: 'md', text: '未保存' })).toBe(
      '<Tag\n  variant="soft"\n  tone="accent"\n  size="md"\n>\n  未保存\n</Tag>',
    );
    expect(tagUsage({ ...v, text: '' })).toBe('<Tag>标签</Tag>');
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
    expect(badgeUsage({ tone: 'neutral', n: 0 })).toBe('<Badge tone="neutral" />');
    expect(badgeUsage({ tone: 'neutral', n: 12 })).toBe('<Badge tone="neutral">12</Badge>');
  });
});

describe('状态点的用法', () => {
  it('八个色调各对一个面板里的状态名；默认色调不写 tone', () => {
    expect(dotUsage({ tone: 'default' })).toBe('<Dot /> 离线');
    expect(dotUsage({ tone: 'quote' })).toBe('<Dot tone="quote" /> 思考中');
    const tones = ['default', 'accent', 'quote', 'star', 'tool', 'warning', 'danger', 'ok'];
    expect(new Set(tones.map(stateName)).size).toBe(8);
  });
});

describe('转圈的用法', () => {
  it('字号是起点（14）时不写 style；色调默认的不写', () => {
    expect(spinnerUsage({ tone: 'default', size: 14 })).toBe('<Spinner /> 正在请求…');
    expect(spinnerUsage({ tone: 'accent', size: 20 })).toBe(
      '<Spinner\n  tone="accent"\n  style={{ fontSize: 20 }}\n/> 正在请求…',
    );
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
