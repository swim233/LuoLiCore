import { describe, expect, it } from 'vitest';
import { buttonImports, buttonUsage } from './button';
import type { ButtonValues } from './button';
import { dustUsage } from './dust';
import { meterUsage } from './meter';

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
