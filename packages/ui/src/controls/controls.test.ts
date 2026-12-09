import { createElement as h } from 'react';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import * as controls from './index';
import { avatarStatus } from './Avatar';
import type { AvatarRes } from './Avatar';
import { CONFIRM_GUARD_MS, confirmAccepts } from './ConfirmButton';
import { activatesOnFocus } from './Tabs';
import * as icons from '../icons';

/* React 这一层只是拼属性：用服务端渲染（不需要 DOM）看渲染出来的属性对不对。
   样子由纯 CSS 管（QA 在展示页上用真实浏览器验收）；两步确认的点击、超时在浏览器里验。
   这个文件在没有 window 的环境里 import 入口，能 import 进来就说明入口加载时不碰 DOM。 */
const {
  Avatar,
  Badge,
  Button,
  Chevron,
  Code,
  Count,
  ConfirmButton,
  Dot,
  Empty,
  Field,
  Fold,
  IconButton,
  Link,
  Meter,
  Notice,
  Roll,
  Row,
  RowButton,
  RowList,
  Seg,
  Skeleton,
  Spinner,
  Stack,
  Stat,
  Switch,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  Time,
  Title,
} = controls;
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('Button', () => {
  it('默认是 type=button、类名 ll-btn，不写样子和尺寸就没有 data-variant、data-size', () => {
    const out = html(h(Button, null, '按钮'));
    expect(out).toBe('<button type="button" class="ll-btn">按钮</button>');
  });
  it('样子和尺寸写成 data- 属性，pressed 写成 aria-pressed，className 拼在库的类名后面，其余属性原样传下去', () => {
    const out = html(
      h(
        Button,
        {
          variant: 'primary',
          size: 'lg',
          pressed: true,
          className: 'mine',
          disabled: true,
          title: '提示',
        },
        '发送',
      ),
    );
    expect(out).toContain('class="ll-btn mine"');
    expect(out).toContain('data-variant="primary"');
    expect(out).toContain('data-size="lg"');
    expect(out).toContain('aria-pressed="true"');
    expect(out).toContain('disabled=""');
    expect(out).toContain('title="提示"');
  });
  it('pressed 为 false 时写 aria-pressed="false"，不写 pressed 时没有这个属性', () => {
    expect(html(h(Button, { pressed: false }))).toContain('aria-pressed="false"');
    expect(html(h(Button))).not.toContain('aria-pressed');
  });
});

describe('IconButton', () => {
  it('类名 ll-icon-btn，aria-label 原样传下去', () => {
    const out = html(h(IconButton, { 'aria-label': '还原' }, h(icons.IconRestore)));
    expect(out).toContain('class="ll-icon-btn"');
    expect(out).toContain('aria-label="还原"');
    expect(out).toContain('<svg');
    expect(out).not.toContain('data-size');
    expect(out).not.toContain('data-edge');
  });
  it('大小和对线的方向写成 data- 属性', () => {
    const out = html(h(IconButton, { 'aria-label': '删除', size: 'sm', edge: 'end' }));
    expect(out).toContain('data-size="sm"');
    expect(out).toContain('data-edge="end"');
  });
});

describe('Switch', () => {
  it('role=switch、aria-checked 跟着 checked，里面有轨道，有 label 才有文字', () => {
    const bare = html(h(Switch, { checked: true, onChange: () => {}, 'aria-label': '动画' }));
    expect(bare).toContain('role="switch"');
    expect(bare).toContain('aria-checked="true"');
    expect(bare).toContain('ll-switch-track');
    expect(bare).not.toContain('ll-switch-label');
    const labeled = html(h(Switch, { checked: false, onChange: () => {}, label: '动画' }));
    expect(labeled).toContain('aria-checked="false"');
    expect(labeled).toContain('<span class="ll-switch-label">动画</span>');
  });
  it('boxed 才写 data-boxed 和 data-size', () => {
    const boxed = html(h(Switch, { checked: false, onChange: () => {}, boxed: true, size: 'lg' }));
    expect(boxed).toContain('data-boxed=""');
    expect(boxed).toContain('data-size="lg"');
    const plain = html(h(Switch, { checked: false, onChange: () => {}, size: 'lg' }));
    expect(plain).not.toContain('data-boxed');
    expect(plain).not.toContain('data-size');
  });
});

describe('Seg', () => {
  it('一组 role=group，当前项 aria-pressed=true，每项带 data-v 和悬停说明', () => {
    const out = html(
      h(Seg, {
        value: 'on',
        onPick: () => {},
        label: '动画',
        items: [
          ['system', '跟随系统'],
          ['on', '开', '一直开着'],
        ],
      }),
    );
    expect(out).toContain('class="ll-seg"');
    expect(out).toContain('role="group"');
    expect(out).toContain('aria-label="动画"');
    expect(out).toContain('data-v="system" aria-pressed="false"');
    expect(out).toContain('title="一直开着"');
    expect(out).toMatch(
      /data-v="on"[^>]*aria-pressed="true"|title="一直开着"[^>]*aria-pressed="true"/,
    );
  });
});

describe('标签、徽标、状态点、小箭头', () => {
  it('Tag 的色调、尺寸写成 data- 属性；不写色调就是无底的默认样子', () => {
    expect(html(h(Tag, null, '群'))).toBe('<span class="ll-tag">群</span>');
    const out = html(h(Tag, { tone: 'star', size: 'md' }, '提示'));
    expect(out).toContain('data-tone="star"');
    expect(out).toContain('data-size="md"');
    expect(html(h(Tag, { tone: 'ok' }, '成功'))).toContain('data-tone="ok"');
    expect(html(h(Tag, { tone: 'danger' }, '出错'))).toContain('data-tone="danger"');
  });
  it('Tag 给了 hue 就是部件色：颜色写在 --ll-tag-c 上，自己的 style 也保留', () => {
    const out = html(h(Tag, { hue: '#5eead4', style: { margin: 2 } }, '今日概况'));
    expect(out).toContain('data-tone="part"');
    expect(out).toContain('--ll-tag-c:#5eead4');
    expect(out).toContain('margin:2');
  });
  it('Code 是等宽的小标签，类名 ll-code', () => {
    expect(html(h(Code, null, 'fetch'))).toBe('<span class="ll-code">fetch</span>');
  });
  it('Badge 没有内容时是空的 span（样式里 :empty 把它藏起来）', () => {
    expect(html(h(Badge))).toBe('<span class="ll-badge"></span>');
    expect(html(h(Badge, { tone: 'accent' }, '3'))).toBe(
      '<span class="ll-badge" data-tone="accent">3</span>',
    );
  });
  it('Dot 只是装饰：aria-hidden，色调写成 data-tone', () => {
    expect(html(h(Dot, { tone: 'danger' }))).toBe(
      '<span class="ll-dot" data-tone="danger" aria-hidden="true"></span>',
    );
  });
  it('Chevron 不写方向时没有 data-dir（由父元素的 aria-expanded 决定）', () => {
    expect(html(h(Chevron))).toBe('<span class="ll-chev" aria-hidden="true"></span>');
    expect(html(h(Chevron, { dir: 'down' }))).toContain('data-dir="down"');
  });
});

describe('Spinner', () => {
  it('服务端也能渲染：当作动画开着，渲染出空的 span（字符由浏览器里的定时器填），色调写成 data-tone', () => {
    expect(html(h(Spinner))).toBe('<span class="ll-spin" aria-hidden="true"></span>');
    expect(html(h(Spinner, { tone: 'tool' }))).toBe(
      '<span class="ll-spin" data-tone="tool" aria-hidden="true"></span>',
    );
  });
});

describe('Avatar 的图的状态', () => {
  it('没有地址是 fail（显示首字）；有地址、还没有结果是 loading', () => {
    expect(avatarStatus(undefined, null)).toBe('fail');
    expect(avatarStatus('/a.png', null)).toBe('loading');
  });
  it('结果是这个地址的：ok 或 fail', () => {
    expect(avatarStatus('/a.png', { src: '/a.png', ok: true })).toBe('ok');
    expect(avatarStatus('/a.png', { src: '/a.png', ok: false })).toBe('fail');
  });
  it('地址换了（结果是旧地址的）又回到 loading；换回有结果的地址时不用重新加载', () => {
    expect(avatarStatus('/b.png', { src: '/a.png', ok: true })).toBe('loading');
    expect(avatarStatus('/a.png', { src: '/a.png', ok: true })).toBe('ok');
  });
  it('图在挂上之前就加载好了（load 事件先到）：状态只由结果定，没有 effect 把它改回 loading', () => {
    // 老做法：挂上时 effect 把 state 设回 loading，load 事件已经发过，就卡在首字
    const res: AvatarRes = { src: 'data:image/png;base64,AAAA', ok: true };
    expect(avatarStatus('data:image/png;base64,AAAA', res)).toBe('ok');
  });
});

describe('ConfirmButton', () => {
  it('变样以后 300 毫秒内的点击不算确认（双击、连点），过了才算', () => {
    expect(confirmAccepts(1000, 1000)).toBe(false);
    expect(confirmAccepts(1000, 1000 + CONFIRM_GUARD_MS - 1)).toBe(false);
    expect(confirmAccepts(1000, 1000 + CONFIRM_GUARD_MS)).toBe(true);
    expect(confirmAccepts(1000, 3000)).toBe(true);
  });
  it('一开始是平常的按钮，没有 data-armed，显示 children', () => {
    const out = html(h(ConfirmButton, { onConfirm: () => {}, armedLabel: '再点一次' }, '恢复'));
    expect(out).toContain('class="ll-btn"');
    expect(out).toContain('>恢复<');
    expect(out).not.toContain('data-armed');
    expect(out).not.toContain('data-variant="danger"');
  });
});

describe('提示条、空状态、骨架条', () => {
  it('Notice：类名 ll-notice，色调和尺寸写成 data- 属性，role 由用的地方传，里面可以放按钮', () => {
    expect(html(h(Notice, null, '加载中…'))).toBe('<span class="ll-notice">加载中…</span>');
    const out = html(
      h(
        Notice,
        { tone: 'danger', size: 'lg', role: 'status', className: 'mine' },
        '没取到',
        h(Button, { size: 'xs' }, '重试'),
      ),
    );
    expect(out).toContain('class="ll-notice mine"');
    expect(out).toContain('data-tone="danger"');
    expect(out).toContain('data-size="lg"');
    expect(out).toContain('role="status"');
    expect(out).toContain('>重试</button>');
  });
  it('Empty：一句话、下一步一句、按钮按这个顺序；没有一句话时直接写的内容自己是那一句；flat 写 data-flat', () => {
    const out = html(
      h(
        Empty,
        { title: '连不上洛璃服务', action: h(Button, { size: 'sm' }, '重试') },
        '连上后会自动恢复',
      ),
    );
    expect(out).toBe(
      '<div class="ll-empty"><b class="ll-empty-title">连不上洛璃服务</b><div class="ll-empty-next">连上后会自动恢复</div><button type="button" class="ll-btn" data-size="sm">重试</button></div>',
    );
    expect(html(h(Empty, null, '加载中…'))).toBe(
      '<div class="ll-empty"><div class="ll-empty-main">加载中…</div></div>',
    );
    expect(html(h(Empty, { flat: true }, '今天还没有回复'))).toContain('data-flat=""');
    expect(html(h(Empty, { flat: false }, 'x'))).not.toContain('data-flat');
  });
  it('Empty：读取失败是一句话加按钮，没有下一步那一行（下一步是 null、undefined、布尔值、空字符串都算没有）', () => {
    const btn = h(Button, { size: 'sm' }, '重试');
    for (const none of [undefined, null, false, true, '', ['', null]])
      expect(html(h(Empty, { title: '没取到', action: btn }, none))).not.toContain('ll-empty-next');
    expect(html(h(Empty, { title: '没取到', action: btn }))).toBe(
      '<div class="ll-empty"><b class="ll-empty-title">没取到</b><button type="button" class="ll-btn" data-size="sm">重试</button></div>',
    );
    expect(html(h(Empty, { title: '加载中…' }))).not.toContain('ll-empty-main');
    expect(html(h(Empty, { action: btn }))).toBe(
      '<div class="ll-empty"><button type="button" class="ll-btn" data-size="sm">重试</button></div>',
    );
  });
  it('Skeleton：是装饰（aria-hidden），不写形状是一条线，block 写 data-shape', () => {
    expect(html(h(Skeleton))).toBe('<span class="ll-skel" aria-hidden="true"></span>');
    const out = html(h(Skeleton, { shape: 'block', style: { height: 120 } }));
    expect(out).toContain('data-shape="block"');
    expect(out).toContain('style="height:120px"');
  });
});

describe('表单项、链接', () => {
  it('Field：没给 htmlFor，标签是 span；给了是 label for；说明同时写进根上的 title', () => {
    const a = html(h(Field, { label: '动画', hint: '跟随系统或手动开关' }, h('i')));
    expect(a).toContain('<span class="ll-field-label">动画</span>');
    expect(a).toContain('title="跟随系统或手动开关"');
    expect(a).toContain('<p class="ll-field-hint">跟随系统或手动开关</p>');
    expect(a.indexOf('<i>')).toBeGreaterThan(a.indexOf('ll-field-label'));
    expect(a.indexOf('<i>')).toBeLessThan(a.indexOf('ll-field-hint'));
    const b = html(
      h(Field, { label: '名字', htmlFor: 'n', layout: 'row' }, h('input', { id: 'n' })),
    );
    expect(b).toContain('<label class="ll-field-label" for="n">名字</label>');
    expect(b).toContain('data-layout="row"');
    expect(b).not.toContain('ll-field-hint');
    expect(b).not.toContain('title=');
  });
  it('Link：新标签页打开、rel 带 noopener noreferrer、title 是地址；auto 写 data-variant', () => {
    const out = html(h(Link, { href: 'https://example.com/a' }, '链接'));
    expect(out).toContain('class="ll-link"');
    expect(out).toContain('href="https://example.com/a"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('title="https://example.com/a"');
    expect(html(h(Link, { href: 'https://a.b', variant: 'auto' }, 'x'))).toContain(
      'data-variant="auto"',
    );
  });
  it('Link：点、按下、双击都不往外冒（外面的点击不会被触发）', () => {
    /* Link 是普通的函数组件：直接调它，拿到渲染出来的 <a> 的属性 */
    const a = Link({ href: 'https://a.b', children: 'x' }) as unknown as {
      props: Record<string, (e: unknown) => void>;
    };
    for (const name of ['onClick', 'onPointerDown', 'onDoubleClick']) {
      let stopped = 0;
      a.props[name]({ stopPropagation: () => stopped++ });
      expect(stopped, name).toBe(1);
    }
  });
  it('Link：用的地方自己传的 onClick、onPointerDown、onDoubleClick 照常调（先调它，再停止冒泡），不会被顶掉', () => {
    const order: string[] = [];
    const a = Link({
      href: 'https://a.b',
      children: 'x',
      onClick: () => order.push('click'),
      onPointerDown: () => order.push('down'),
      onDoubleClick: () => order.push('dbl'),
    }) as unknown as { props: Record<string, (e: unknown) => void> };
    for (const [name, mine] of [
      ['onClick', 'click'],
      ['onPointerDown', 'down'],
      ['onDoubleClick', 'dbl'],
    ] as const) {
      order.length = 0;
      a.props[name]({ stopPropagation: () => order.push('stop') });
      expect(order, name).toEqual([mine, 'stop']);
    }
  });
});

describe('统计格、数字滚动、能量槽', () => {
  it('Stat 方格：小标题在上、数字在下，下面放能量槽', () => {
    const out = html(h(Stat, { label: '输入 token', value: '1,234' }, h(Meter, { value: 0.5 })));
    expect(out).toContain('class="ll-stat"');
    expect(out).not.toContain('data-variant');
    expect(out.indexOf('ll-stat-label')).toBeLessThan(out.indexOf('ll-stat-value'));
    expect(out.indexOf('ll-stat-value')).toBeLessThan(out.indexOf('ll-meter'));
  });
  it('Stat 头条：大数字后面跟单位，不显示标签', () => {
    const out = html(h(Stat, { variant: 'hero', label: '回复', value: '42', unit: '次回复' }));
    expect(out).toContain('data-variant="hero"');
    expect(out).toContain('<span class="ll-stat-unit">次回复</span>');
    expect(out).not.toContain('ll-stat-label');
  });
  it('Stat 一行：标签和数字放在一行里，单位不显示', () => {
    const out = html(h(Stat, { variant: 'row', label: '失败', value: '3', unit: '次' }));
    expect(out).toContain('data-variant="row"');
    expect(out).toContain(
      '<div class="ll-stat-line"><span class="ll-stat-label">失败</span><span class="ll-stat-value">3</span></div>',
    );
    expect(out).not.toContain('ll-stat-unit');
  });
  it('Roll：挂上的第一帧就是真值（fmt(value)，不是 fmt(0)），可以换 fmt 和类名；先给 0 的挂上时仍是 0', () => {
    expect(html(h(Roll, { value: 1234 }))).toBe('<span class="ll-roll">1,234</span>');
    expect(
      html(h(Roll, { value: 5, fmt: (n: number) => n.toFixed(1) + '%', className: 'x' })),
    ).toBe('<span class="ll-roll x">5.0%</span>');
    expect(html(h(Roll, { value: 0 }))).toBe('<span class="ll-roll">0</span>');
  });
  it('Meter：role=meter，aria-valuenow 是百分数，宽度是百分数，超出 0–1 的截断，不是数的当 0', () => {
    const out = html(h(Meter, { value: 0.256, label: '缓存命中率' }));
    expect(out).toContain('role="meter"');
    expect(out).toContain('aria-valuemin="0"');
    expect(out).toContain('aria-valuemax="100"');
    expect(out).toContain('aria-valuenow="26"');
    expect(out).toContain('aria-label="缓存命中率"');
    expect(out).toContain('style="width:25.60%"');
    expect(html(h(Meter, { value: 3 }))).toContain('aria-valuenow="100"');
    expect(html(h(Meter, { value: -1 }))).toContain('aria-valuenow="0"');
    expect(html(h(Meter, { value: NaN }))).toContain('style="width:0.00%"');
    expect(html(h(Meter, { value: 0.5, tone: 'danger' }))).toContain('data-tone="danger"');
    expect(html(h(Meter, { value: 0.5, size: 'xs' }))).toContain('data-size="xs"');
  });
  it('Stack：每段的宽度是份量占总量的百分数，不写颜色按顺序取深浅（第三段是 30%），没有总量时宽度是 0', () => {
    const out = html(
      h(Stack, {
        label: 'token 按用途',
        segments: [{ value: 70 }, { value: 20, color: 'red', label: '缓存' }, { value: 10 }],
      }),
    );
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="token 按用途"');
    expect(out).toContain('width:70.00%');
    expect(out).toContain('width:20.00%');
    expect(out).toContain('width:10.00%');
    expect(out).toContain('background:red');
    expect(out).toContain('title="缓存"');
    expect(out).toMatch(/100%, transparent/);
    expect(out).toMatch(/30%, transparent/);
    const total = html(h(Stack, { total: 200, segments: [{ value: 50 }] }));
    expect(total).toContain('width:25.00%');
    expect(html(h(Stack, { segments: [{ value: 0 }] }))).toContain('width:0');
  });
});

describe('图标', () => {
  it('每个图标都是 aria-hidden 的 svg，大小默认 1em，颜色跟着文字', () => {
    for (const [name, Icon] of Object.entries(icons)) {
      if (typeof Icon !== 'function') continue;
      const out = html(h(Icon as ComponentType));
      expect(out, name).toContain('<svg');
      expect(out, name).toContain('aria-hidden="true"');
      expect(out, name).toContain('width="1em"');
      expect(out, name).toMatch(/currentColor/);
    }
  });
  it('抄来的 Lucide 图标统一成 24 格、线宽 2、圆头圆角', () => {
    const out = html(h(icons.IconCheck));
    expect(out).toContain('viewBox="0 0 24 24"');
    expect(out).toContain('stroke-width="2"');
    expect(out).toContain('stroke-linecap="round"');
    expect(out).toContain('stroke-linejoin="round"');
  });
  it('图标的属性可以覆盖默认值（大小、类名）', () => {
    const out = html(h(icons.IconX, { width: 24, className: 'x' }));
    expect(out).toContain('width="24"');
    expect(out).toContain('class="x"');
  });
});

describe('折叠、标签页、列表行', () => {
  it('Fold：渲染成 details.ll-fold，头是 summary.ll-fold-head，内容跟在后面；默认收着', () => {
    const out = html(h(Fold, { head: '已结束（3）' }, h('p', null, '内容')));
    expect(out).toBe(
      '<details class="ll-fold"><summary class="ll-fold-head">已结束（3）</summary><p>内容</p></details>',
    );
  });
  it('Fold：defaultOpen、open 都是展开着；open={false} 是收着（受控）；多余的属性传给 details', () => {
    expect(html(h(Fold, { head: 'x', defaultOpen: true }))).toContain(
      '<details class="ll-fold" open="">',
    );
    expect(html(h(Fold, { head: 'x', open: true }))).toContain(' open=""');
    expect(html(h(Fold, { head: 'x', open: false, defaultOpen: true }))).not.toContain('open');
    const out = html(
      h(Fold, {
        head: 'x',
        headClassName: 'my-head',
        className: 'mine',
        id: 'f1',
        'data-k': 'v',
      } as never),
    );
    expect(out).toContain('<summary class="ll-fold-head my-head">');
    expect(out).toContain('class="ll-fold mine"');
    expect(out).toContain('id="f1"');
    expect(out).toContain('data-k="v"');
  });
  it('Tabs：tablist、tab、tabpanel 的角色和属性对：选中的 aria-selected，只渲染选中的面板（Tab 键顺序、aria-controls 要挂上以后才有，在浏览器里验）', () => {
    const out = html(
      h(
        Tabs,
        { defaultValue: 'a' },
        h(
          TabList,
          { 'aria-label': '会话' },
          h(Tab, { value: 'a' }, '甲'),
          h(Tab, { value: 'b', size: 'sm' }, '乙'),
        ),
        h(TabPanel, { value: 'a' }, '甲的内容'),
        h(TabPanel, { value: 'b' }, '乙的内容'),
      ),
    );
    expect(out).toContain('class="ll-tabs');
    expect(out).toContain('role="tablist"');
    expect(out).toContain('class="ll-tabs-list');
    expect(out).toMatch(/<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*>甲<\/button>/);
    expect(out).toMatch(/<button[^>]*role="tab"[^>]*aria-selected="false"[^>]*>乙<\/button>/);
    expect(out).toContain('data-size="sm"');
    expect(out).toContain('role="tabpanel"');
    expect(out).toContain('甲的内容');
    expect(out).not.toContain('乙的内容');
  });
  it('Tabs：activateOnFocus 只在方向键、Home、End 把焦点挪过来时选中；Tab 键把焦点带进标签条、程序把焦点放上来（没有按键）都不选中；没开时一律不选中', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'])
      expect(activatesOnFocus(true, key)).toBe(true);
    // 没有选中项时 Tab 键落到第一个标签：得到焦点，但不选中
    expect(activatesOnFocus(true, 'Tab')).toBe(false);
    expect(activatesOnFocus(true, null)).toBe(false);
    expect(activatesOnFocus(true, 'Enter')).toBe(false);
    for (const key of ['ArrowRight', 'Tab', null]) {
      expect(activatesOnFocus(false, key)).toBe(false);
      expect(activatesOnFocus(undefined, key)).toBe(false);
    }
  });
  it('Tabs：侧栏写 data-variant="side"，orientation="vertical" 时 aria-orientation 是 vertical', () => {
    const out = html(
      h(
        Tabs,
        { defaultValue: 'a', orientation: 'vertical' },
        h(TabList, { variant: 'side' }, h(Tab, { value: 'a' }, '外观')),
      ),
    );
    expect(out).toContain('data-variant="side"');
    expect(out).toContain('aria-orientation="vertical"');
  });
  it('Tabs：右栏里的标签页写 data-variant="row"，标签后面可以带计数', () => {
    const out = html(
      h(
        Tabs,
        { defaultValue: 'mem' },
        h(
          TabList,
          { variant: 'row' },
          h(Tab, { value: 'mem' }, '记忆', h(Count, null, '12')),
          h(Tab, { value: 'info' }, '信息'),
        ),
      ),
    );
    expect(out).toContain('data-variant="row"');
    expect(out).toContain('<span class="ll-count">12</span>');
  });
  it('Row：头、标题、次要文字、右列按顺序；没给头就没有头那一格；wrap 写 data-wrap；selected 写 aria-current', () => {
    const out = html(
      h(Row, { lead: '群', title: '标题', sub: '预览', side: '11:20', wrap: true, selected: true }),
    );
    expect(out.startsWith('<div class="ll-row"')).toBe(true);
    expect(out).toContain('data-wrap=""');
    expect(out).toContain('aria-current="true"');
    const order = ['ll-row-lead', 'll-row-main', 'll-row-title', 'll-row-sub', 'll-row-side'].map(
      (c) => out.indexOf(c),
    );
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const bare = html(h(Row, { title: '只有标题' }));
    expect(bare).not.toContain('ll-row-lead');
    expect(bare).not.toContain('ll-row-sub');
    expect(bare).not.toContain('ll-row-side');
    expect(bare).not.toContain('aria-current');
    expect(bare).not.toContain('data-wrap');
  });
  it('Row：lines=1 是一行的，行尾的操作放在右列后面；不写这两样就没有', () => {
    const out = html(
      h(Row, { title: '外观', lines: 1, side: 'x', actions: h('i', { className: 'a' }) }),
    );
    expect(out).toContain('data-lines="1"');
    expect(out.indexOf('ll-row-side')).toBeLessThan(out.indexOf('ll-row-acts'));
    const two = html(h(Row, { title: '外观', lines: 2 }));
    expect(two).not.toContain('data-lines');
    expect(two).not.toContain('ll-row-acts');
  });
  it('RowList：行的列表，类名 ll-row-list', () => {
    expect(html(h(RowList, { role: 'list' }, h('i')))).toBe(
      '<div class="ll-row-list" role="list"><i></i></div>',
    );
  });
  it('RowButton：根是 button，默认 type=button，其余属性传下去，后面接的东西放在最后', () => {
    const out = html(
      h(
        RowButton,
        { title: '会话', 'aria-label': '会话，没有新消息', className: 'conv-item' } as never,
        h('i', { className: 'll-row-full' }),
      ),
    );
    expect(out.startsWith('<button type="button" class="ll-row conv-item"')).toBe(true);
    expect(out).toContain('aria-label="会话，没有新消息"');
    expect(out.endsWith('<i class="ll-row-full"></i></button>')).toBe(true);
  });
});

describe('头像', () => {
  it('没有图：首字加颜色，大小写成 data-size，默认 34 不写', () => {
    const out = html(h(Avatar, { name: '读书会', color: 'var(--ll-who-2)', size: 28 }));
    expect(out).toContain('class="ll-avatar"');
    expect(out).toContain('data-size="28"');
    expect(out).toContain('--ll-av-c:var(--ll-who-2)');
    expect(out).toContain('>读</span>');
    expect(out).not.toContain('<img');
    expect(html(h(Avatar, { name: '读书会' }))).not.toContain('data-size');
  });
  it('首字：取名字的第一个字符（不拆开代理对）；字母、数字用等宽；可以用 mark 代替', () => {
    expect(controls.firstChar('  星空观测站')).toBe('星');
    expect(controls.firstChar('😀 群')).toBe('😀');
    expect(controls.firstChar('')).toBe('');
    expect(controls.isMono('A')).toBe(true);
    expect(controls.isMono('7')).toBe(true);
    expect(controls.isMono('>_')).toBe(true);
    expect(controls.isMono('读')).toBe(false);
    expect(html(h(Avatar, { name: 'Nori' }))).toContain('data-mono=""');
    expect(html(h(Avatar, { name: 'CLI 会话', mark: '>_' }))).toContain('&gt;_</span>');
    expect(html(h(Avatar, { name: '读书会' }))).not.toContain('data-mono');
  });
  it('有图：先带着图和首字渲染（图加载完才藏首字、图加载失败退回首字，在浏览器里验）', () => {
    const out = html(h(Avatar, { name: '读书会', src: '/a.png' }));
    expect(out).toContain('<img class="ll-avatar-img" src="/a.png" alt=""');
    expect(out).toContain('>读</span>');
    expect(out).not.toContain('data-img');
  });
});

describe('标题', () => {
  it('五种各自的默认标签：页面 h2、栏 h3、小节 h4、导航和卡片 div；as 可以改', () => {
    expect(html(h(Title, { level: 'page' }, '读书会'))).toBe(
      '<h2 class="ll-title" data-level="page">读书会</h2>',
    );
    expect(html(h(Title, { level: 'col' }, '记忆'))).toContain('<h3 ');
    expect(html(h(Title, { level: 'sec' }, '全部会话'))).toContain('<h4 ');
    expect(html(h(Title, { level: 'nav' }, '核心服务'))).toContain('<div ');
    expect(html(h(Title, { level: 'card' }, '会话'))).toContain('<div ');
    expect(html(h(Title, { level: 'card', as: 'h2' }, '会话'))).toContain('<h2 ');
  });
  it('小节的计数在后面；别的种类不带计数', () => {
    const out = html(h(Title, { level: 'sec', count: '14 个' }, '全部会话'));
    expect(out).toContain('<span class="ll-title-count">14 个</span>');
    expect(html(h(Title, { level: 'col', count: '14 个' }, '记忆'))).not.toContain('count');
  });
  it('卡片的部件色点：颜色写在 --ll-title-c 上', () => {
    expect(html(h(Title, { level: 'card', hue: '#6fb6ff' }, '会话'))).toContain(
      '--ll-title-c:#6fb6ff',
    );
  });
  it('小节能折叠：写了 expanded 才有按钮和小箭头，aria-expanded 跟着；没写就是平的标题', () => {
    const open = html(h(Title, { level: 'sec', expanded: true }, '定时'));
    expect(open).toContain('<button type="button" class="ll-title-fold" aria-expanded="true">');
    expect(open).toContain('ll-chev');
    expect(html(h(Title, { level: 'sec', expanded: false }, '定时'))).toContain(
      'aria-expanded="false"',
    );
    expect(html(h(Title, { level: 'sec' }, '定时'))).not.toContain('button');
    expect(html(h(Title, { level: 'col', expanded: true }, '记忆'))).not.toContain('button');
  });
});

describe('时间', () => {
  it('Time 渲染成 <time>：写法是 formatTime 的，dateTime 是 ISO，悬停是完整的年月日时分秒', () => {
    const t = new Date(2026, 11, 9, 19, 24, 5);
    const out = html(h(Time, { value: t, now: new Date(2026, 11, 9, 23, 0) }));
    expect(out).toContain('class="ll-time"');
    expect(out).toContain(`dateTime="${t.toISOString()}"`);
    expect(out).toContain('title="2026-12-09 19:24:05"');
    expect(out).toContain('>19:24</time>');
  });
  it('Time 写 clock 时用带钟点的写法：昨天写「昨天 21:05」；不写是「昨天」；悬停和 dateTime 不变', () => {
    const t = new Date(2026, 11, 8, 21, 5, 0);
    const now = new Date(2026, 11, 9, 8, 0);
    expect(html(h(Time, { value: t, now }))).toContain('>昨天</time>');
    const out = html(h(Time, { value: t, now, clock: true }));
    expect(out).toContain('>昨天 21:05</time>');
    expect(out).toContain('title="2026-12-08 21:05:00"');
    expect(out).not.toContain('clock');
  });
  it('Time 的时间无效（NaN、无效的 Date）时渲染空的 <time>，没有 dateTime 和 title，不抛错', () => {
    for (const bad of [NaN, new Date(NaN)]) {
      const out = html(h(Time, { value: bad }));
      expect(out).toContain('class="ll-time"');
      expect(out).toContain('></time>');
      expect(out).not.toContain('dateTime');
      expect(out).not.toContain('title=');
    }
  });
});
