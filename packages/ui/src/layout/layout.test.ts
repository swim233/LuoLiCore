import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Col, ColHead, ColScroll, HeadLine, Kv, KvItem, SetRow, Window } from './index';

/* 版面的零件只是拼属性和结构：服务端渲染看对不对。尺寸、滚动条、栏头盖在内容上面这些样子在展示页的真实浏览器里量 */
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('Window 和栏', () => {
  it('窗口是光面：光和抖动在最前面、亮边在最后；标题栏里「● 名字 计数」，右边放动作；栏放在 .ll-win-body 里', () => {
    const out = html(
      h(
        Window,
        { title: '会话', count: '14 个', hue: '#6fb6ff', actions: h('button', null, '还原') },
        h(Col, { side: 'main' }, '主栏'),
      ),
    );
    expect(out.startsWith('<section class="ll-lit ll-win"')).toBe(true);
    expect(out).toContain('--ll-lit-hue:#6fb6ff');
    const order = [
      'll-lit-glow',
      'll-win-head',
      'll-win-title',
      'll-count',
      'll-win-actions',
      'll-win-body',
      'll-lit-line',
    ].map((c) => out.indexOf(c));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).toContain('data-level="card"');
    expect(out).toContain('--ll-title-c:#6fb6ff');
    expect(out).toContain('<h2 class="ll-win-title">');
  });
  it('没有计数、没有动作时对应的块不出；hue 不写时不改光的颜色', () => {
    const out = html(h(Window, { title: '今日概况' }));
    expect(out).not.toContain('ll-count');
    expect(out).not.toContain('ll-win-actions');
    expect(out).not.toContain('--ll-lit-hue');
  });
  it('bare：不画光面的外框（没有 .ll-lit、光和抖动、亮边），只留标题栏和栏；写在根上的类名、属性照给', () => {
    const out = html(
      h(
        Window,
        {
          title: '会话',
          count: '14 个',
          hue: '#6fb6ff',
          bare: true,
          className: 'x',
          'aria-label': '会话（全屏）',
        },
        h(Col, { side: 'main' }, '主栏'),
      ),
    );
    expect(out.startsWith('<div class="ll-win x" data-bare=""')).toBe(true);
    expect(out).not.toContain('ll-lit');
    expect(out).not.toContain('--ll-lit-hue');
    expect(out).toContain('aria-label="会话（全屏）"');
    // 标题栏里点的颜色照给，栏照放在 .ll-win-body 里
    expect(out).toContain('--ll-title-c:#6fb6ff');
    expect(out.indexOf('ll-win-head')).toBeLessThan(out.indexOf('ll-win-body'));
    expect(out.indexOf('ll-win-body')).toBeLessThan(out.indexOf('data-side="main"'));
  });
  it('Col：左栏、右栏是 <aside>，主栏是 <section>，side 写成 data-side', () => {
    expect(html(h(Col, { side: 'left' }))).toBe('<aside class="ll-col" data-side="left"></aside>');
    expect(html(h(Col, { side: 'right', className: 'x' }))).toBe(
      '<aside class="ll-col x" data-side="right"></aside>',
    );
    expect(html(h(Col, { side: 'main' }))).toBe(
      '<section class="ll-col" data-side="main"></section>',
    );
  });
  it('栏头、栏头里的一行、滚动区；滚动区 underHead 才写 data-under-head', () => {
    expect(html(h(ColHead, null, '全部会话'))).toBe('<div class="ll-col-head">全部会话</div>');
    expect(html(h(HeadLine, null, '读书会'))).toBe('<div class="ll-head-line">读书会</div>');
    expect(html(h(ColScroll, null, 'x'))).toBe('<div class="ll-col-scroll">x</div>');
    expect(html(h(ColScroll, { underHead: true }, 'x'))).toContain('data-under-head=""');
  });
});

describe('Kv：名称和值', () => {
  it('一对是 <dt>、<dd> 直接排在 <dl> 里；mono 写 data-mono；名称一列的宽可改', () => {
    const out = html(
      h(
        Kv,
        { labelWidth: 120 },
        h(KvItem, { label: '周期' }, '每周日 20:00'),
        h(KvItem, { label: '环境变量', mono: true }, 'LLM_BASE_URL'),
      ),
    );
    expect(out).toBe(
      '<dl class="ll-kv" style="--ll-kv-w:120px"><dt>周期</dt><dd>每周日 20:00</dd><dt>环境变量</dt><dd data-mono="">LLM_BASE_URL</dd></dl>',
    );
    expect(html(h(Kv, null))).toBe('<dl class="ll-kv"></dl>');
    expect(html(h(Kv, { labelWidth: '8em' }))).toContain('--ll-kv-w:8em');
  });
});

describe('SetRow：设置行', () => {
  it('名称不能点时是一段字，没有箭头；说明和控件按需出', () => {
    const out = html(h(SetRow, { name: '动画' }, h('i')));
    expect(out).toContain('<span class="ll-setname">动画</span>');
    expect(out).not.toContain('<button');
    expect(out).not.toContain('ll-setdesc');
    expect(out).toContain('<div class="ll-setrow-ctl"><i></i></div>');
    expect(html(h(SetRow, { name: '动画' }))).not.toContain('ll-setrow-ctl');
  });
  it('名称能点：是按钮，后面一个箭头；改过的点在箭头前面；selected 写 aria-current 和 aria-pressed', () => {
    const out = html(
      h(SetRow, {
        name: '重试次数',
        desc: '失败后再试几次',
        changed: true,
        selected: true,
        onName: () => {},
      }),
    );
    expect(out).toContain('aria-current="true"');
    expect(out).toContain('<button type="button" class="ll-setname" aria-pressed="true">');
    expect(out).toContain('ll-setdesc">失败后再试几次');
    const order = ['重试次数', 'll-mdot', 'll-setname-chev'].map((c) => out.indexOf(c));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(order.every((n) => n >= 0)).toBe(true);
    const idle = html(h(SetRow, { name: 'x', onName: () => {} }));
    expect(idle).toContain('aria-pressed="false"');
    expect(idle).not.toContain('aria-current');
    expect(idle).not.toContain('ll-mdot');
  });
  it('状态：不 wide 时在控件那一格里、控件前面；wide 时在名称那一行的右边，控件另占一行；foot 在最后', () => {
    const plain = html(h(SetRow, { name: 'x', state: h('b'), foot: h('u') }, h('i')));
    expect(plain).not.toContain('data-wide');
    expect(plain).toContain('<div class="ll-setrow-ctl"><b></b><i></i></div>');
    expect(plain.endsWith('<div class="ll-setrow-foot"><u></u></div></div>')).toBe(true);
    const wide = html(h(SetRow, { name: 'x', wide: true, state: h('b') }, h('i')));
    expect(wide).toContain('data-wide=""');
    expect(wide).toContain('<div class="ll-setrow-state"><b></b></div>');
    expect(wide).toContain('<div class="ll-setrow-ctl"><i></i></div>');
    expect(wide.indexOf('ll-setrow-state')).toBeLessThan(wide.indexOf('ll-setrow-ctl'));
    // 没有控件、只有状态时，状态仍有地方放
    expect(html(h(SetRow, { name: 'x', state: h('b') }))).toContain(
      '<div class="ll-setrow-ctl"><b></b></div>',
    );
  });
});
