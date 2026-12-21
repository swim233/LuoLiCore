import { useState } from 'react';
import { Button, Meter, Roll, Stack, Stat } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { Group, useStageKind } from '../shared';

/* 「统计格」「数字滚动」「能量槽」三块 */

const pct = (v: number) => v.toFixed(1) + '%';

export function StatBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-stat">
      <Stage kind={kind}>
        <div className="sc-pill-row" style={{ alignItems: 'flex-start' }}>
          <div className="sc-env-stack" style={{ width: 460 }}>
            <span className="sc-stage-tag">小（默认）：圆角 10</span>
            <div className="sc-m-grid" data-demo="stat-tiles">
              <Stat label="今天的回复" value={<Roll value={128} />} />
              <Stat label="缓存命中率" value={<Roll value={62.5} fmt={pct} />}>
                <Meter value={0.625} label="缓存命中率" />
              </Stat>
            </div>
            <span className="sc-stage-tag">大（size="md"）：圆角 12</span>
            <div className="sc-m-grid" data-demo="stat-tiles-md">
              <Stat size="md" label="今天的回复" value={<Roll value={128} />} />
              <Stat size="md" label="缓存命中率" value={<Roll value={62.5} fmt={pct} />}>
                <Meter value={0.625} label="缓存命中率" />
              </Stat>
            </div>
          </div>
          <div className="sc-env-today" data-demo="stat-window">
            <Stat variant="hero" value={<Roll value={128} />} unit="次回复" />
            <Stat
              variant="row"
              label="token"
              value={
                <>
                  输入 <b>12,345</b> · 输出 <b>3,210</b>
                </>
              }
            />
            <Stat
              variant="row"
              label="失败"
              value={
                <>
                  <b>3</b> 次
                </>
              }
            >
              <Meter value={0.08} tone="danger" label="失败率" />
            </Stat>
          </div>
        </div>
      </Stage>
    </Group>
  );
}

export function RollBlock() {
  const kind = useStageKind();
  const [v, setV] = useState(1234);
  const bump = () => setV(Math.round(Math.random() * 90000));
  return (
    <Group id="ctl-roll">
      <Stage kind={kind}>
        <div className="sc-pill-row" style={{ alignItems: 'center' }}>
          <span style={{ fontSize: 'var(--ll-text-figure)', fontWeight: 600 }} data-demo="roll-big">
            <Roll value={v} data-demo="roll" />
          </span>
          <Roll value={v / 10} fmt={pct} data-demo="roll-pct" />
          <Button onClick={bump} data-demo="roll-bump">
            改数
          </Button>
          <Button onClick={() => setV(0)} data-demo="roll-zero">
            归零
          </Button>
        </div>
      </Stage>
    </Group>
  );
}

export function MeterBlock() {
  const kind = useStageKind();
  const [v, setV] = useState(0.45);
  return (
    <Group id="ctl-meter">
      <Stage kind={kind}>
        <div className="sc-env-stack" style={{ maxWidth: 360 }}>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(v * 100)}
            aria-label="能量槽的值"
            onChange={(e) => setV(Number(e.target.value) / 100)}
            data-demo="meter-range"
          />
          <Meter value={v} label="缓存命中率" data-demo="meter" />
          <Meter value={v} tone="danger" label="失败率" data-demo="meter-danger" />
          <Meter value={v} size="xs" label="行下的细条" data-demo="meter-xs" />
          <Stack
            label="token 按用途"
            data-demo="stack"
            segments={[{ value: 62 }, { value: 24 }, { value: 9 }, { value: 5 }]}
          />
          <div className="sc-pill-row">
            <Button onClick={() => setV(Math.min(1, v + 0.1))} data-demo="meter-plus">
              加 10%
            </Button>
            <Button onClick={() => setV(Math.max(0, v - 0.1))} data-demo="meter-minus">
              减 10%
            </Button>
          </div>
        </div>
      </Stage>
    </Group>
  );
}
