import { useEffect, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { Button, Chevron, Meter, Roll, Seg, Switch } from '../../src/controls';
import { Select, Slider } from '../../src/forms';
import { fx, hoverHandlers } from '../../src/fx';
import { IconCheck } from '../../src/icons';
import { useMotionOn } from '../../src/motion';
import { CATEGORIES } from '../entries';
import { categoryCounts, entryTotal, pointerInBox } from '../lib/home';
import { FIGURES, FIGURE_MAX, MODELS } from './data';

/* 首页的六张格子。每张：上面是能玩的小演示，下面是名称（链接，后面一个小箭头，点了进那一页）。
   鼠标在格子上时，鼠标所在的地方亮一团光（位置写进 --mx、--my，样式里画）；占几列几行写在样式里（data-tile），窄了跟着容器重排 */

function Bento({
  tile,
  title,
  to,
  children,
}: {
  tile: string;
  title: string;
  to: string;
  children: ReactNode;
}) {
  return (
    <article className="sp-b" data-tile={tile} onPointerMove={glowFollow}>
      <div className="sp-b-demo">{children}</div>
      <a className="sp-b-cap" href={`#${to}`}>
        {title}
        <Chevron />
      </a>
    </article>
  );
}

/** 鼠标在哪，光就亮在哪（位置按元素自己的坐标算，展示页缩放以后也对） */
function glowFollow(e: PointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  const p = pointerInBox(e.clientX, e.clientY, el.getBoundingClientRect(), el.offsetWidth);
  el.style.setProperty('--mx', `${p.x}px`);
  el.style.setProperty('--my', `${p.y}px`);
}

const handlers = hoverHandlers();
/** 数字每隔这么久换一个（毫秒） */
const FIGURE_MS = 2400;

/** 一个滚动的数字、小字、一条能量槽；动画关着时不换数，停在第一个 */
function Figures() {
  const motion = useMotionOn();
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!motion) {
      setI(0);
      return;
    }
    const id = setInterval(() => setI((n) => n + 1), FIGURE_MS);
    return () => clearInterval(id);
  }, [motion]);
  const n = FIGURES[(motion ? i : 0) % FIGURES.length]!;
  return (
    <div className="sp-fig">
      <span className="sp-fig-num">
        <Roll value={n} />
      </span>
      <span className="sp-fig-unit">今日 token</span>
      <Meter value={n / FIGURE_MAX} label="今日额度" />
    </div>
  );
}

function FormControls() {
  const [on, setOn] = useState(true);
  const [seg, setSeg] = useState('md');
  const [vol, setVol] = useState(60);
  return (
    <div className="sp-form">
      <Select aria-label="用哪个模型" options={MODELS} defaultValue="demo-chat-fast" />
      <div className="sp-form-row">
        <Seg
          label="尺寸"
          value={seg}
          items={[
            ['sm', '小'],
            ['md', '中'],
            ['lg', '大'],
          ]}
          onPick={setSeg}
        />
        <Switch aria-label="开关" checked={on} onChange={setOn} />
      </div>
      <Slider size="md" aria-label="滑块" value={vol} onValueChange={setVol} unit="%" />
    </div>
  );
}

export function Tiles() {
  const counts = categoryCounts(CATEGORIES);
  return (
    <section className="sp-bento">
      <Bento tile="hover" title="夜空窗口与悬停效果" to="hover">
        <div className="ll-sky ll-hover sp-win" data-ll-hover="tilt" {...handlers}>
          <i className="ll-edge" />
          <b>此刻</b>
          <span>正在回复 2 个会话</span>
          <i className="ll-sky-vig" aria-hidden="true" />
        </div>
      </Bento>
      <Bento tile="button" title="按钮" to="button">
        <div className="sp-zoomed">
          <Button>整理</Button>
          <Button variant="primary">
            <IconCheck />
            发送
          </Button>
          <Button variant="danger">中止</Button>
          <Button variant="glass">
            回到最新
            <Chevron dir="down" />
          </Button>
          <Button variant="ghost">返回</Button>
        </div>
      </Bento>
      <Bento tile="figures" title="数字滚动与能量槽" to="meter">
        <Figures />
      </Bento>
      <Bento tile="form" title="表单控件" to="select">
        <FormControls />
      </Bento>
      <Bento tile="dust" title="星尘" to="dust">
        <div
          className="sp-burst ll-sky"
          onPointerDown={(e) => fx.burst(e.clientX, e.clientY, { n: 44, speed: 180 })}
        >
          <span>点击触发</span>
          <i className="ll-sky-vig" aria-hidden="true" />
        </div>
      </Bento>
      <article className="sp-b sp-b-index" data-tile="index" onPointerMove={glowFollow}>
        <div className="sp-index">
          <b>{entryTotal(CATEGORIES)}</b>
          <span>条目</span>
        </div>
        <nav aria-label="条目">
          {counts.map((c) => (
            <a key={c.id} href={`#${c.first}`}>
              <span>{c.title}</span>
              <i>{c.count}</i>
            </a>
          ))}
        </nav>
      </article>
    </section>
  );
}
