import { describe, expect, it } from 'vitest';
import { ENTRIES } from '../entries';
import { initialValues } from '../lib/demo';
import { DIALOG_HUES } from '../lib/dialog-hues';
import type { Values } from './types';
import { dialogUsage } from './dialog';
import type { DialogValues } from './dialog';
import { dropdownUsage } from './dropdown';
import type { DropdownValues } from './dropdown';
import { inWindowUsage } from './in-window';
import type { InWindowValues } from './in-window';
import { LINE_MAX, lineWidth } from './jsx';
import { menuUsage } from './menu';
import type { MenuValues } from './menu';
import { popoverUsage } from './popover';
import type { PopoverValues } from './popover';
import { toastUsage } from './toast';
import type { ToastValues } from './toast';
import { tooltipUsage } from './tooltip';
import type { TooltipValues } from './tooltip';

/* 「浮层」这一类各页的用法代码：和默认值一样的属性不写，改了的才出现；每一行都放得进预览右边那一栏 */
const wide = (usage: string) => usage.split('\n').filter((l) => lineWidth(l) > LINE_MAX);

describe('下拉钮的用法', () => {
  const base: DropdownValues = {
    kind: 'pill',
    size: 'md',
    icon: false,
    text: '更多操作',
    opens: 'menu',
    disabled: false,
    open: false,
  };
  it('默认值：MenuButton 只有文字，不写 kind、size', () => {
    const usage = dropdownUsage(base);
    expect(usage).toContain('<MenuButton>');
    expect(usage).toContain('更多操作');
    expect(usage).not.toContain('kind');
    expect(usage).not.toContain('size');
  });
  it('槽、尺寸、禁用才写出来；只有图标时是图标加 aria-label，不写文字', () => {
    const usage = dropdownUsage({ ...base, kind: 'slot', size: 'sm', disabled: true });
    expect(usage).toContain('kind="slot"');
    expect(usage).toContain('size="sm"');
    expect(usage).toContain('disabled');
    const icon = dropdownUsage({ ...base, icon: true });
    expect(icon).toContain('icon');
    expect(icon).toContain('<IconMore />');
    expect(icon).toContain('aria-label="更多"');
    expect(icon).not.toContain('更多操作');
  });
  it('打开的是弹出框时换成 Popover、PopoverButton、PopoverContent', () => {
    const usage = dropdownUsage({ ...base, opens: 'popover' });
    expect(usage).toContain('<Popover>');
    expect(usage).toContain('<PopoverButton>');
    expect(usage).toContain('<PopoverContent>');
    expect(usage).not.toContain('Menu');
  });
  it('每一种组合都放得进那一栏', () => {
    for (const opens of ['menu', 'popover'])
      for (const kind of ['pill', 'slot'])
        for (const size of ['xs', 'sm', 'md', 'lg'])
          for (const icon of [true, false])
            expect(
              wide(dropdownUsage({ ...base, opens, kind, size, icon, disabled: true })),
            ).toEqual([]);
  });
});

describe('下拉菜单的用法', () => {
  const base: MenuValues = {
    content: 'plain',
    side: 'bottom',
    align: 'start',
    grow: true,
    open: false,
    time: true,
    avatar: false,
    density: 'std',
    conv: '星空观测站',
  };
  it('默认值：下拉钮加菜单，方向 bottom、对齐 start 不写', () => {
    const usage = menuUsage(base);
    expect(usage).toContain('<MenuButton>');
    expect(usage).toContain('<MenuContent>');
    expect(usage).toContain('tone="danger"');
    expect(usage).toContain('lead={<IconPlus />}');
  });
  it('方向、对齐不是默认值才写；对齐的默认值：长开是 start，不长开是 center', () => {
    expect(menuUsage({ ...base, side: 'top', align: 'end' })).toContain('side="top"');
    expect(menuUsage({ ...base, align: 'end' })).toContain('align="end"');
    expect(menuUsage({ ...base, grow: false })).toContain('align="start"');
    expect(menuUsage({ ...base, grow: false, align: 'center' })).not.toContain('align');
    expect(menuUsage({ ...base, side: 'right' })).toContain('align="start"');
  });
  it('不长开：MenuTrigger 加 render={<Button />}，没有 MenuButton', () => {
    const usage = menuUsage({ ...base, grow: false });
    expect(usage).toContain('<MenuTrigger');
    expect(usage).toContain('render={<Button />}');
    expect(usage).not.toContain('MenuButton');
  });
  it('当前项：钮是槽，写当前会话；状态和会话列表是舞台里当前的值', () => {
    const usage = menuUsage({ ...base, content: 'current', conv: '读书会' });
    expect(usage).toContain('kind="slot"');
    expect(usage).toContain('{cur}');
    expect(usage).toContain(`useState('读书会')`);
    expect(usage).toContain('current={t === cur}');
    expect(usage).toContain(`['周末打球', '昨天'],`);
  });
  it('勾选：勾选项、单选组，状态是当前的值；菜单点了不收是 Base UI 的默认，不写 closeOnClick', () => {
    const usage = menuUsage({
      ...base,
      content: 'checks',
      time: false,
      avatar: true,
      density: 'loose',
    });
    expect(usage).toContain('useState(false)');
    expect(usage).toContain('useState(true)');
    expect(usage).toContain(`useState('loose')`);
    expect(usage).toContain('<MenuCheckboxItem');
    expect(usage).toContain('<MenuRadioGroup');
    expect(usage).toContain('value="tight"');
    expect(usage).not.toContain('closeOnClick');
  });
  it('分组：组、组标题、分隔线', () => {
    const usage = menuUsage({ ...base, content: 'groups' });
    expect(usage).toContain('<MenuGroup>');
    expect(usage).toContain('<MenuGroupLabel>');
    expect(usage).toContain('<MenuSeparator />');
  });
  it('每一种组合都放得进那一栏', () => {
    for (const content of ['plain', 'current', 'checks', 'groups'])
      for (const grow of [true, false])
        for (const side of ['bottom', 'top', 'right', 'left'])
          for (const align of ['start', 'center', 'end'])
            expect(wide(menuUsage({ ...base, content, grow, side, align }))).toEqual([]);
  });
});

describe('弹出框的用法', () => {
  const base: PopoverValues = {
    trigger: 'button',
    side: 'bottom',
    align: 'start',
    hover: false,
    content: 'short',
    open: false,
  };
  it('默认值：下拉钮加一句说明，不写 side、align', () => {
    const usage = popoverUsage(base);
    expect(usage).toContain('<PopoverButton>');
    expect(usage).toContain('<PopoverContent>');
    expect(usage).toContain('<PopoverDescription>');
    expect(usage).not.toContain('PopoverTitle');
    expect(usage).not.toContain('PopoverClose');
  });
  it('对齐的默认值：长开（下拉钮、不悬停、往上下开）是 start，别的是 center', () => {
    expect(popoverUsage({ ...base, align: 'center' })).toContain('align="center"');
    expect(popoverUsage({ ...base, trigger: 'trigger' })).toContain('align="start"');
    expect(popoverUsage({ ...base, trigger: 'trigger', align: 'center' })).not.toContain('align');
    expect(popoverUsage({ ...base, hover: true })).toContain('align="start"');
    expect(popoverUsage({ ...base, side: 'left' })).toContain('align="start"');
    expect(popoverUsage({ ...base, side: 'left' })).toContain('side="left"');
  });
  it('悬停打开写在触发元素上；按钮触发是 PopoverTrigger 加 render={<Button />}', () => {
    expect(popoverUsage({ ...base, hover: true })).toContain('openOnHover');
    const usage = popoverUsage({ ...base, trigger: 'trigger' });
    expect(usage).toContain('<PopoverTrigger');
    expect(usage).toContain('render={<Button />}');
    expect(usage).not.toContain('PopoverButton');
  });
  it('标题与按钮：多一个标题、一个 PopoverClose', () => {
    const usage = popoverUsage({ ...base, content: 'full' });
    expect(usage).toContain('PopoverTitle');
    expect(usage).toContain('<PopoverClose');
  });
  it('每一种组合都放得进那一栏', () => {
    for (const trigger of ['button', 'trigger'])
      for (const hover of [true, false])
        for (const content of ['short', 'full'])
          for (const side of ['top', 'bottom', 'right', 'left'])
            for (const align of ['start', 'center', 'end'])
              expect(wide(popoverUsage({ ...base, trigger, hover, content, side, align }))).toEqual(
                [],
              );
  });
});

describe('在窗口里的用法', () => {
  const base: InWindowValues = { which: 'menu', height: 260, open: false };
  it('窗口用 ref 接住，传给浮层的 container；窗口是光面，里面放光和细线', () => {
    const usage = inWindowUsage(base);
    expect(usage).toContain('useRef<HTMLDivElement>(null)');
    expect(usage).toContain('className="ll-lit"');
    expect(usage).toContain('<LitLayers />');
    expect(usage).toContain('<i className="ll-lit-line" />');
    expect(usage).toContain('ref={win}');
    expect(usage).toContain('container={win}');
  });
  it('菜单和弹出框各一种写法', () => {
    expect(inWindowUsage(base)).toContain('<MenuContent');
    expect(inWindowUsage({ ...base, which: 'popover' })).toContain('<PopoverContent');
  });
  it('每一种都放得进那一栏', () => {
    for (const which of ['menu', 'popover'])
      expect(wide(inWindowUsage({ ...base, which }))).toEqual([]);
  });
});

describe('提示气泡的用法', () => {
  const base: TooltipValues = {
    text: '缩小到缩略',
    side: 'top',
    align: 'center',
    delay: 500,
    disabled: false,
  };
  it('默认值：触发的元素是子元素，aria-label 和气泡里的字一样；不写 side、align、delay', () => {
    const usage = tooltipUsage(base);
    expect(usage).toContain('content="缩小到缩略"');
    expect(usage).toContain('aria-label="缩小到缩略"');
    expect(usage).not.toMatch(/side|align|delay|disabled/);
  });
  it('方向、对齐、延迟、禁用不是默认值才写', () => {
    const usage = tooltipUsage({ ...base, side: 'bottom', align: 'end', delay: 0, disabled: true });
    expect(usage).toContain('side="bottom"');
    expect(usage).toContain('align="end"');
    expect(usage).toContain('delay={0}');
    expect(usage).toContain('disabled');
  });
  it('文字里有双引号时写成 {…}；每一种都放得进那一栏', () => {
    expect(tooltipUsage({ ...base, text: 'a"b' })).toContain(`content={'a"b'}`);
    expect(
      wide(tooltipUsage({ ...base, side: 'bottom', align: 'start', delay: 250, disabled: true })),
    ).toEqual([]);
  });
});

describe('对话框和确认框的用法', () => {
  const base: DialogValues = {
    kind: 'dialog',
    size: 'md',
    closable: true,
    tone: 'default',
    hue: 'default',
    title: '会话设置',
    description: '仅对此会话生效。',
    open: false,
  };
  it('对话框：Dialog 加触发按钮、标题、说明、按钮区；尺寸 md 不写，关闭按钮写 closable', () => {
    const usage = dialogUsage(base);
    expect(usage).toContain('<Dialog>');
    expect(usage).toContain('<DialogTrigger');
    expect(usage).toContain('<DialogContent closable>');
    expect(usage).toContain('<DialogFooter>');
    expect(usage).not.toContain('size');
    expect(usage).not.toContain('ConfirmDialog');
  });
  it('尺寸不是 md 才写；没有关闭按钮不写 closable；说明空着不写 DialogDescription', () => {
    expect(dialogUsage({ ...base, size: 'lg', closable: false })).toContain(
      '<DialogContent size="lg">',
    );
    expect(dialogUsage({ ...base, description: '' })).not.toContain('DialogDescription');
  });
  it('确认框：写 ConfirmDialog，trigger、title、description、onConfirm；危险的多一个 tone', () => {
    const usage = dialogUsage({ ...base, kind: 'confirm', title: '清空此会话？' });
    expect(usage).toContain('<ConfirmDialog');
    expect(usage).toContain('trigger={<Button>打开</Button>}');
    expect(usage).toContain('title="清空此会话？"');
    expect(usage).toContain('description="仅对此会话生效。"');
    expect(usage).toContain('onConfirm={clearConversation}');
    expect(usage).not.toContain('tone');
    expect(dialogUsage({ ...base, kind: 'confirm', tone: 'danger' })).toContain('tone="danger"');
  });
  it('光的颜色选「默认」时不写 hue，选了别的才写出那一种颜色（对话框、确认框都一样）', () => {
    expect(dialogUsage(base)).not.toContain('hue');
    expect(dialogUsage({ ...base, kind: 'confirm' })).not.toContain('hue');
    expect(dialogUsage({ ...base, hue: 'sessions' })).toContain('hue="#6fb6ff"');
    expect(dialogUsage({ ...base, kind: 'confirm', hue: 'tasks' })).toContain('hue="#f29fd0"');
    /* 对话框里 hue 在 size 后面、closable 前面 */
    const usage = dialogUsage({ ...base, size: 'lg', hue: 'settings' });
    expect(usage.indexOf('size="lg"')).toBeLessThan(usage.indexOf('hue="#b4bfe6"'));
    expect(usage.indexOf('hue="#b4bfe6"')).toBeLessThan(usage.indexOf('closable'));
  });
  it('每一种组合都放得进那一栏', () => {
    for (const kind of ['dialog', 'confirm'])
      for (const tone of ['default', 'danger'])
        for (const size of ['sm', 'md', 'lg'])
          for (const closable of [true, false])
            for (const hue of DIALOG_HUES.map((h) => h.key))
              expect(
                wide(
                  dialogUsage({
                    ...base,
                    kind,
                    tone,
                    size,
                    closable,
                    hue,
                    title: '清空此会话？',
                    description: '清空后无法恢复。',
                  }),
                ),
              ).toEqual([]);
  });
});

describe('toast 的用法', () => {
  const base: ToastValues = {
    tone: 'default',
    title: '',
    message: '已恢复默认布局',
    action: false,
    duration: 4000,
  };
  it('默认值：根上放一个 Toaster，toast 一行，只有文字', () => {
    const usage = toastUsage(base);
    expect(usage.startsWith('<Toaster />')).toBe(true);
    expect(usage).toContain(`toast('已恢复默认布局');`);
  });
  it('有选项时文字一行、选项一行一项；停留 4000 是 Toaster 的默认，不写；别的写出来', () => {
    const usage = toastUsage({ ...base, tone: 'danger', title: '出错了', duration: 6000 });
    expect(usage).toContain(`tone: 'danger',`);
    expect(usage).toContain(`title: '出错了',`);
    expect(usage).toContain('duration: 6000,');
    expect(toastUsage({ ...base, tone: 'danger' })).not.toContain('duration');
    expect(toastUsage({ ...base, duration: 0 })).toContain('duration: 0,');
  });
  it('带操作：action 里一个 label、一个 onClick', () => {
    const usage = toastUsage({ ...base, action: true });
    expect(usage).toContain('action: {');
    expect(usage).toContain(`label: '撤销',`);
    expect(usage).toContain('onClick: undo,');
  });
  it('文字里有单引号时转义；每一种都放得进那一栏', () => {
    expect(toastUsage({ ...base, message: `it's` })).toContain(`'it\\'s'`);
    for (const tone of ['default', 'danger'])
      for (const action of [true, false])
        for (const title of ['', '标题'])
          expect(
            wide(
              toastUsage({
                ...base,
                tone,
                action,
                title,
                message: '请求失败（429），已重试 2 次',
                duration: 6000,
              }),
            ),
          ).toEqual([]);
  });
});

describe('引入和用法对得上：引入里的名字都用到了，用法里用到的组件、钩子都引入了', () => {
  const ids = ['dropdown', 'menu', 'popover', 'in-window', 'tooltip', 'dialog', 'toast'];
  /** 各项取值的组合：下拉、分段、开关取全部，文字取空和初始值，滑块取初始值 */
  function combos(id: string): Values[] {
    const page = ENTRIES.find((e) => e.id === id)!.page!;
    let all: Values[] = [initialValues(page.controls)];
    for (const c of page.controls) {
      const values: (string | number | boolean)[] =
        c.kind === 'select' || c.kind === 'seg'
          ? c.options.map(([v]) => v)
          : c.kind === 'switch'
            ? [false, true]
            : c.kind === 'text'
              ? ['', c.init]
              : [c.init];
      all = all.flatMap((v) => values.map((x) => ({ ...v, [c.key]: x })));
    }
    return all;
  }
  const importedNames = (imports: string): string[] =>
    [...imports.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}/g)].flatMap((m) =>
      m[1]!
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean),
    );

  it.each(ids)('%s：每一种取值的组合都对得上', (id) => {
    const page = ENTRIES.find((e) => e.id === id)!.page!;
    for (const v of combos(id)) {
      const usage = page.usage(v);
      const names = importedNames(page.imports(v));
      for (const n of names)
        expect(usage, `${id} ${JSON.stringify(v)} 引入了没用到的 ${n}`).toMatch(
          new RegExp(`\\b${n}\\b`),
        );
      /* 泛型参数（useRef<HTMLDivElement>）不是组件 */
      const used = new Set(
        [...usage.matchAll(/<([A-Z][A-Za-z]*)/g)]
          .map((m) => m[1]!)
          .filter((n) => !n.startsWith('HTML')),
      );
      for (const n of used)
        expect(names, `${id} ${JSON.stringify(v)} 用了没引入的 ${n}`).toContain(n);
      for (const hook of ['useState', 'useRef'])
        if (usage.includes(`${hook}(`) || usage.includes(`${hook}<`))
          expect(names, `${id} 用了 ${hook} 没引入`).toContain(hook);
    }
  });

  it('对话框：说明空着时用法里没有 DialogDescription，引入里也没有', () => {
    const page = ENTRIES.find((e) => e.id === 'dialog')!.page!;
    const v = { ...initialValues(page.controls), description: '' };
    expect(page.usage(v)).not.toContain('DialogDescription');
    expect(page.imports(v)).not.toContain('DialogDescription');
    expect(page.imports(initialValues(page.controls))).toContain('DialogDescription');
  });
});
