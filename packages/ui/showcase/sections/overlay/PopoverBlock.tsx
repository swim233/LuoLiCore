import { useState } from 'react';
import type { CSSProperties } from 'react';
import { Button, Dot, RowButton, Switch } from '../../../src/controls';
import {
  Popover,
  PopoverButton,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
  createPopoverHandle,
} from '../../../src/overlay';
import type { PopoverContentProps } from '../../../src/overlay';
import { Stage } from '../../components/Stage';
import { Group } from '../controls/shared';
import './dropdown-demo.css';

/* 「弹出框」一块：用下拉钮点开的（长开）、悬停打开的和不接鼠标的（不长开）、四个方向三种对齐、长开的对齐、内容很长、贴边翻面、多个按钮共用一个 */
const SIDES: readonly [NonNullable<PopoverContentProps['side']>, string][] = [
  ['top', '上'],
  ['right', '右'],
  ['bottom', '下'],
  ['left', '左'],
];
const ALIGNS: readonly [NonNullable<PopoverContentProps['align']>, string][] = [
  ['start', '起'],
  ['center', '中'],
  ['end', '末'],
];

function Rows() {
  return (
    <>
      <PopoverTitle>各群的状态</PopoverTitle>
      {[
        ['tool', '星空观测站', '调用工具'],
        ['star', '周末打球', '回复中'],
        ['', '读书会', '空闲'],
      ].map(([tone, name, st]) => (
        <div className="sc-ov-row" key={name}>
          <Dot tone={(tone || undefined) as 'tool' | 'star' | undefined} />
          <b>{name}</b>
          <span>{st}</span>
        </div>
      ))}
    </>
  );
}

const shared = createPopoverHandle<string>();

function Edge() {
  return (
    <div className="sc-ov-edge" data-demo="pop-edge">
      <Popover>
        <PopoverButton data-edge="br">右下角，向下</PopoverButton>
        <PopoverContent side="bottom" align="end">
          <PopoverTitle>向下放不下</PopoverTitle>
          <PopoverDescription>自动翻到上面</PopoverDescription>
        </PopoverContent>
      </Popover>
      <Popover>
        <PopoverTrigger render={<Button size="sm" data-edge="r" />}>右边，向右</PopoverTrigger>
        <PopoverContent side="right" align="center">
          <PopoverTitle>向右放不下</PopoverTitle>
          <PopoverDescription>自动翻到左边</PopoverDescription>
        </PopoverContent>
      </Popover>
      <Popover>
        <PopoverButton data-edge="bl">左下角，向下</PopoverButton>
        <PopoverContent side="bottom" align="start">
          <PopoverTitle>向下放不下</PopoverTitle>
          <PopoverDescription>自动翻到上面</PopoverDescription>
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function PopoverBlock() {
  const [edge, setEdge] = useState(false);
  return (
    <Group id="ov-popover">
      <Stage kind="page">
        <div className="sc-ov-row-demo" data-demo="pop-basic">
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">点开</span>
            <Popover>
              <PopoverButton data-pop="click">弹出框</PopoverButton>
              <PopoverContent>
                <PopoverTitle>删除之前</PopoverTitle>
                <PopoverDescription>此会话的全部消息会一起删除。</PopoverDescription>
                <div className="sc-ov-actions">
                  <PopoverClose render={<Button size="sm" />}>关闭</PopoverClose>
                </div>
              </PopoverContent>
            </Popover>
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">悬停打开</span>
            <Popover>
              <PopoverTrigger
                openOnHover
                delay={200}
                closeDelay={100}
                render={<Button variant="glass" />}
                data-pop="hover"
              >
                各群的状态
              </PopoverTrigger>
              <PopoverContent>
                <Rows />
              </PopoverContent>
            </Popover>
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">只认悬停</span>
            <Popover hoverOnly>
              <PopoverTrigger
                openOnHover
                delay={200}
                render={<Button variant="glass" />}
                data-pop="passive"
              >
                悬停
              </PopoverTrigger>
              <PopoverContent passive>
                <Rows />
              </PopoverContent>
            </Popover>
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">行的滑动高亮</span>
            <Popover>
              <PopoverButton data-pop="glide">任务列表</PopoverButton>
              <PopoverContent
                glide=".ll-row"
                style={{ width: 300, '--ll-popover-pad': '6px' } as CSSProperties}
              >
                {[
                  ['提醒大家周日晚上聊聊这周读到的章节', '每周日 20:00'],
                  ['提醒大家周六下午 3 点聚会', '11-16 10:00'],
                  ['提醒小雨早点睡', '每天 22:30'],
                ].map(([t, sub]) => (
                  <RowButton key={t} title={t} sub={sub} />
                ))}
              </PopoverContent>
            </Popover>
          </div>
        </div>
      </Stage>
      <h4 className="sc-h4">方向与对齐</h4>
      <Stage kind="page">
        <div className="sc-ov-grid" data-demo="pop-grid">
          {SIDES.map(([side, sn]) =>
            ALIGNS.map(([align, an]) => (
              <Popover key={`${side}-${align}`}>
                <PopoverTrigger render={<Button size="sm" variant="soft" />}>
                  {sn}·{an}
                </PopoverTrigger>
                <PopoverContent side={side} align={align}>
                  <PopoverDescription>
                    side={side}，align={align}
                  </PopoverDescription>
                </PopoverContent>
              </Popover>
            )),
          )}
        </div>
      </Stage>
      <h4 className="sc-h4">长开的对齐</h4>
      <Stage kind="page">
        <div className="sc-ov-row-demo" data-demo="pop-grow-align">
          {(
            [
              ['start', 'bottom', '起·下'],
              ['center', 'bottom', '中·下'],
              ['end', 'bottom', '末·下'],
              ['start', 'top', '起·上'],
              ['end', 'top', '末·上'],
            ] as const
          ).map(([align, side, label]) => (
            <Popover key={`${side}-${align}`}>
              <PopoverButton data-pop={`grow-${side}-${align}`}>{label}</PopoverButton>
              <PopoverContent side={side} align={align}>
                <PopoverTitle>
                  {side}·{align}
                </PopoverTitle>
                <PopoverDescription>每天 08:00 说说天气</PopoverDescription>
              </PopoverContent>
            </Popover>
          ))}
        </div>
      </Stage>
      <h4 className="sc-h4">内容很长</h4>
      <Stage kind="page">
        <div className="sc-ov-row-demo">
          <Popover>
            <PopoverButton data-pop="long">很长的内容</PopoverButton>
            <PopoverContent>
              <PopoverTitle>四十行</PopoverTitle>
              {Array.from({ length: 40 }, (_, i) => (
                <p className="sc-ov-p" key={i}>
                  第 {i + 1} 行
                </p>
              ))}
            </PopoverContent>
          </Popover>
          <Popover handle={shared}>
            {({ payload }) => (
              <PopoverContent>
                <PopoverTitle>共用的弹出框</PopoverTitle>
                <PopoverDescription>按钮「{payload}」打开的内容</PopoverDescription>
              </PopoverContent>
            )}
          </Popover>
          <PopoverTrigger handle={shared} payload="一" render={<Button size="sm" />}>
            共用·一
          </PopoverTrigger>
          <PopoverTrigger handle={shared} payload="二" render={<Button size="sm" />}>
            共用·二
          </PopoverTrigger>
          <span className="sc-ov-cap">两个按钮共用一个弹出框</span>
        </div>
      </Stage>
      <h4 className="sc-h4">贴着视口边缘</h4>
      <div className="sc-pill-row">
        <Switch
          checked={edge}
          onChange={setEdge}
          label="贴着视口边缘的按钮"
          data-demo="pop-edge-switch"
        />
      </div>
      {edge && <Edge />}
    </Group>
  );
}
