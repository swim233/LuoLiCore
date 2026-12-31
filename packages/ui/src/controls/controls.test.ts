import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import * as controls from './index';
import { avatarStatus } from './Avatar';
import type { AvatarRes } from './Avatar';
import { createConfirmClicks } from './ConfirmButton';
import { activatesOnFocus } from './Tabs';

/* React 这一层只是拼属性：用服务端渲染（不需要 DOM）看渲染出来的属性对不对。
   样子由纯 CSS 管（在展示页上用真实浏览器看）；两步确认的点击、超时在浏览器里验。
   这个文件在没有 window 的环境里 import 入口，能 import 进来就说明入口加载时不碰 DOM。 */
const { Button, Empty, Link, Roll } = controls;
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('Avatar 的图的状态', () => {
  it('图在挂上之前就加载好了（load 事件先到）：状态只由结果定，没有 effect 把它改回 loading', () => {
    // 老做法：挂上时 effect 把 state 设回 loading，load 事件已经发过，就卡在首字
    const res: AvatarRes = { src: 'data:image/png;base64,AAAA', ok: true };
    expect(avatarStatus('data:image/png;base64,AAAA', res)).toBe('ok');
  });
});

/* 在这些时刻（毫秒）各点一下，每一下算什么 */
function clicksAt(...times: number[]) {
  const read = createConfirmClicks();
  let armed = false;
  return times.map((now) => {
    const click = read(armed, now);
    if (click) armed = click === 'arm';
    return click;
  });
}

describe('ConfirmButton', () => {
  it('变样以后 300 毫秒内的点击不算确认（双击、连点），过了才算', () => {
    expect(clicksAt(0, 0, 299, 300)).toEqual(['arm', null, null, 'confirm']);
    expect(clicksAt(0, 2000)).toEqual(['arm', 'confirm']);
  });

  it('执行以后要停手满 300 毫秒，下一下才算第一次点：一直快点只执行一次', () => {
    const fast = clicksAt(...Array.from({ length: 30 }, (_, i) => i * 80));
    expect(fast.filter((c) => c === 'confirm')).toHaveLength(1);
    expect(clicksAt(0, 300, 550, 849, 1149)).toEqual(['arm', 'confirm', null, null, 'arm']);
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
});

describe('数字滚动', () => {
  it('Roll：挂上的第一帧就是真值（fmt(value)，不是 fmt(0)）；先给 0 的挂上时仍是 0', () => {
    expect(html(h(Roll, { value: 1234 }))).toBe('<span class="ll-roll">1,234</span>');
    expect(html(h(Roll, { value: 0 }))).toBe('<span class="ll-roll">0</span>');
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
