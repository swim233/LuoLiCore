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
   样子由纯 CSS 管（在展示页上用真实浏览器看）；两步确认的点击、超时在浏览器里验。
   这个文件在没有 window 的环境里 import 入口，能 import 进来就说明入口加载时不碰 DOM。 */
const { Button, Empty, Link, Roll, Time } = controls;
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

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
});

describe('空状态', () => {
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
});

describe('链接', () => {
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

describe('数字滚动', () => {
  it('Roll：挂上的第一帧就是真值（fmt(value)，不是 fmt(0)），可以换 fmt 和类名；先给 0 的挂上时仍是 0', () => {
    expect(html(h(Roll, { value: 1234 }))).toBe('<span class="ll-roll">1,234</span>');
    expect(
      html(h(Roll, { value: 5, fmt: (n: number) => n.toFixed(1) + '%', className: 'x' })),
    ).toBe('<span class="ll-roll x">5.0%</span>');
    expect(html(h(Roll, { value: 0 }))).toBe('<span class="ll-roll">0</span>');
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
});

describe('标签页', () => {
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
});

describe('时间', () => {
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
