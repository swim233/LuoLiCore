import { useRef, useState } from 'react';
import { Button } from '../../../src/controls';
import { edgeRun, fx } from '../../../src/fx';
import { LitWin } from '../../components/LitWin';
import { Stage } from '../../components/Stage';
import { CATEGORY_HUE } from '../../lib/stage-lit';
import { Group } from '../controls/shared';

/* 「星尘」一块：对着一个矩形迸发、汇聚、消散。三样都只收「屏幕上的矩形或点」，不认识窗口；动画关了什么也不放。
   汇聚、消散时矩形先藏起来，等星尘落完再回来；展示页的 Worker 在 showcase/fx.worker.ts */
export function DustBlock() {
  const rectRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(true);
  const rect = () => rectRef.current!.getBoundingClientRect();
  const centre = () => {
    const r = rect();
    return [r.left + r.width / 2, r.top + r.height / 2] as const;
  };
  return (
    <Group id="fx-dust">
      <div className="sc-pill-row sc-fx-ctl">
        <Button
          data-demo="fx-burst"
          onClick={() => {
            const [x, y] = centre();
            fx.burst(x, y);
          }}
        >
          迸发
        </Button>
        <Button
          data-demo="fx-assemble"
          onClick={() => {
            const r = rect();
            setShown(false);
            void fx.assemble(r).then(() => {
              setShown(true);
              edgeRun(rectRef.current);
              fx.burst(r.left + r.width / 2, r.top + r.height / 2, { n: 14, speed: 80 });
            });
          }}
        >
          汇聚
        </Button>
        <Button
          data-demo="fx-scatter"
          onClick={() => {
            fx.scatter(rect());
            setShown(false);
            setTimeout(() => setShown(true), 1600);
          }}
        >
          消散
        </Button>
      </div>
      <Stage kind="page">
        <div className="sc-fx-stage">
          <LitWin
            ref={rectRef}
            hue={CATEGORY_HUE.fx}
            y="100%"
            className="sc-fx-win sc-fx-rect"
            data-demo="fx-rect"
            style={{ visibility: shown ? 'visible' : 'hidden' }}
          >
            <i className="ll-edge" />
            <span>目标矩形</span>
          </LitWin>
        </div>
      </Stage>
    </Group>
  );
}
