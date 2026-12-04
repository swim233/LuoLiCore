import { useState } from 'react';
import { hideGlides, useGlide } from '../../../src/scroll';
import { Button, RowButton } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { Group } from '../controls/shared';

/* 「悬停高亮」一块：鼠标滑过一列行，一块边光高亮跟着滑过去；动画关掉时只淡入淡出。
   按钮调 hideGlides()：库不认识外壳，窗口开始形变这类「该淡掉了」的时刻由用的地方调它；先把鼠标停在一行上再点，高亮淡掉，鼠标再动、那一行停稳了才出来 */
const ROWS: [string, string][] = [
  ['星空观测站', '洛璃：好的，周六早上八点北门集合'],
  ['周末打球', '群友：那就先按下午三点来'],
  ['读书会', '有人在吗，这周读到哪一章了'],
  ['CLI 会话', '星星落进口袋里，口袋里装着一整个夏天'],
  ['推荐几部科幻小说', '任务到点 · 提醒我看科幻小说的书评'],
];
const MENU = ['星空观测站', '周末打球', '读书会', '＋ 新对话'];

function Rows() {
  const g = useGlide('.ll-row');
  return (
    <div
      className="sc-scr-rows"
      data-demo="glide-rows"
      ref={(el) => {
        g.list.current = el;
      }}
    >
      <i
        className="ll-glide"
        ref={(el) => {
          g.glide.current = el;
        }}
        aria-hidden="true"
      />
      {ROWS.map(([title, sub]) => (
        <RowButton key={title} title={title} sub={sub} />
      ))}
    </div>
  );
}

function Menu() {
  const g = useGlide('.sc-scr-menu > button');
  return (
    <div
      className="sc-scr-menu"
      role="menu"
      data-demo="glide-menu"
      ref={(el) => {
        g.list.current = el;
      }}
    >
      <i
        className="ll-glide"
        ref={(el) => {
          g.glide.current = el;
        }}
        aria-hidden="true"
      />
      {MENU.map((t) => (
        <button key={t} type="button" role="menuitem" className="ll-glide-item">
          {t}
        </button>
      ))}
    </div>
  );
}

export function GlideBlock() {
  const [n, setN] = useState(0);
  return (
    <Group id="scr-glide">
      <div className="sc-pill-row sc-scr-ctl">
        <Button
          onClick={() => {
            hideGlides();
            setN((v) => v + 1);
          }}
          data-demo="glide-hide"
        >
          hideGlides()
        </Button>
        <span className="sc-stage-tag">先将鼠标停在一行上 · 已点击 {n} 次</span>
      </div>
      <Stage kind="lit">
        <div className="sc-pill-row" style={{ alignItems: 'flex-start' }}>
          <Rows />
          <Menu />
        </div>
      </Stage>
    </Group>
  );
}
