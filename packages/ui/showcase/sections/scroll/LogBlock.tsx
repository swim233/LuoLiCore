import { useState } from 'react';
import { Pane, VirtualLog } from '../../../src/scroll';
import type { ScrollState } from '../../../src/scroll';
import { Button, Seg } from '../../../src/controls';
import { LitWin } from '../../components/LitWin';
import { logRow } from '../../components/LogRows';
import { Stage } from '../../components/Stage';
import { CATEGORY_HUE } from '../../lib/stage-lit';
import { Group } from '../controls/shared';

/* 「长列表」一块：能加条目、贴底时上推、往上翻着时不被拉回、滚到底（jumpKey）、停在某一条（会话 B，anchorKey 是第 20 条）、顶部补条目后位置不动；
   会话 C 只有 1 条，开着 bottomAlign：不满一屏时贴着底，空在上面，新增的条目往上推（第 3 条起排满）；
   「在底部」「靠近顶部」是 onScrollState 报的（离顶不到 160px 算靠近） */
const msg = logRow;
type Conv = 'a' | 'b' | 'c';
const count = (conv: Conv) => (conv === 'c' ? 1 : 40);
const base = (conv: Conv) =>
  Array.from({ length: count(conv) }, (_, i) => msg(`${conv}${i + 1}`, i + 1));

export function LogBlock() {
  const [conv, setConv] = useState<Conv>('a');
  const [epoch, setEpoch] = useState(0);
  const [items, setItems] = useState(() => base('a'));
  const [next, setNext] = useState(41);
  const [older, setOlder] = useState(0);
  const [jump, setJump] = useState(0);
  const [st, setSt] = useState<ScrollState>({
    atBottom: true,
    nearTop: false,
    fromBottom: 0,
    viewH: 0,
  });
  const add = (k: number) => {
    setItems((v) => [
      ...v,
      ...Array.from({ length: k }, (_, i) => msg(`${conv}${next + i}`, next + i)),
    ]);
    setNext(next + k);
  };
  const prepend = () => {
    const k = older + 3;
    setItems((v) => [...[3, 2, 1].map((i) => msg(`${conv}old${older + i}`, -(older + i))), ...v]);
    setOlder(k);
  };
  const choose = (c: Conv) => {
    setConv(c);
    setEpoch((e) => e + 1);
    setItems(base(c));
    setNext(count(c) + 1);
    setOlder(0);
  };
  return (
    <Group id="scr-log">
      <div className="sc-pill-row sc-scr-ctl">
        <Seg<Conv>
          label="会话"
          value={conv}
          onPick={choose}
          items={[
            ['a', 'A · 到底'],
            ['b', 'B · 第 20 条'],
            ['c', 'C · 1 条贴底'],
          ]}
        />
        <Button onClick={() => add(1)} data-demo="log-add">
          新增一条
        </Button>
        <Button onClick={() => add(4)} data-demo="log-add4">
          新增四条
        </Button>
        <Button onClick={() => setJump((j) => j + 1)} data-demo="log-jump">
          滚到底
        </Button>
        <Button onClick={prepend} data-demo="log-prepend">
          顶部新增三条
        </Button>
        <span className="sc-stage-tag" data-demo="log-state">
          在底部：{st.atBottom ? '是' : '否'} · 靠近顶部：{st.nearTop ? '是' : '否'}
        </span>
      </div>
      <Stage kind="page">
        <LitWin hue={CATEGORY_HUE.scroll} scale={1.1} className="sc-scr-win" data-demo="log-window">
          <div className="sc-scr-title">时间线</div>
          <Pane
            top={<div className="sc-scr-bar">星空观测站</div>}
            bottom={<div className="sc-scr-composer">输入框</div>}
          >
            <VirtualLog
              className="sc-scr-log"
              items={items}
              resetKey={`${conv}${epoch}`}
              label="时间线"
              bottomAlign={conv === 'c'}
              anchorKey={conv === 'b' ? 'b20' : null}
              jumpKey={jump}
              onScrollState={(n) =>
                setSt((p) => (p.atBottom === n.atBottom && p.nearTop === n.nearTop ? p : n))
              }
            />
          </Pane>
        </LitWin>
      </Stage>
    </Group>
  );
}
