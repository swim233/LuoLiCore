import { useState } from 'react';
import type { CSSProperties } from 'react';
import { Button } from '../../../src/controls';
import { IconPlus } from '../../../src/icons';
import {
  Menu,
  MenuButton,
  MenuContent,
  MenuItem,
  MenuSeparator,
  Popover,
  PopoverButton,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
} from '../../../src/overlay';
import { LitDot, LitWin } from '../../components/LitWin';
import { Stage } from '../../components/Stage';
import { CATEGORY_HUE } from '../../lib/stage-lit';
import { Group } from '../controls/shared';

/* 「在窗口里」一块：光面的窗口（overflow: hidden，带 transform），里面的菜单和弹出框（都用库的下拉钮，长开）用 container 留在窗口里 */
const CONVS = ['星空观测站', '周末打球', '读书会', '推荐几部科幻小说', '周一的例会', '旅行计划'];

function Win({ name, height }: { name: string; height: number }) {
  /* container 要的是元素：用 state 接 ref，窗口挂上以后弹出框才拿得到 */
  const [win, setWin] = useState<HTMLDivElement | null>(null);
  const [moved, setMoved] = useState(false);
  return (
    <div className="sc-ov-wincell">
      <LitWin
        ref={setWin}
        hue={CATEGORY_HUE.overlay}
        y="100%"
        scale={1.1}
        className="sc-ov-win"
        data-demo={name}
        data-moved={moved ? '' : undefined}
        style={{ height }}
      >
        <div className="sc-ov-win-bar">
          <b>
            <LitDot />
            窗口标题
          </b>
          <Menu>
            <MenuButton
              kind="slot"
              data-win-menu={name}
              style={{ '--ll-dd-min': '120px' } as CSSProperties}
            >
              {CONVS[0]}
            </MenuButton>
            <MenuContent container={win}>
              {CONVS.map((t, i) => (
                <MenuItem key={t} current={i === 0} hint={i < 2 ? '昨天' : undefined}>
                  {t}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem lead={<IconPlus />}>新对话</MenuItem>
            </MenuContent>
          </Menu>
          <Popover>
            <PopoverButton data-win-pop={name}>3 个任务</PopoverButton>
            <PopoverContent container={win} align="end">
              <PopoverTitle>此会话的任务</PopoverTitle>
              <PopoverDescription>每天 08:00 说说天气</PopoverDescription>
              {Array.from({ length: 6 }, (_, i) => (
                <p className="sc-ov-p" key={i}>
                  第 {i + 1} 个任务
                </p>
              ))}
            </PopoverContent>
          </Popover>
        </div>
        <div className="sc-ov-win-body">
          {Array.from({ length: 12 }, (_, i) => (
            <p key={i}>窗口里的内容：第 {i + 1} 行</p>
          ))}
        </div>
      </LitWin>
      <div className="sc-ov-actions-left">
        <Button size="sm" onClick={() => setMoved(!moved)} data-win-move={name}>
          移动窗口
        </Button>
        <span className="sc-ov-cap">浮层随窗口移动</span>
      </div>
    </div>
  );
}

export function WindowBlock() {
  return (
    <Group id="ov-window">
      <Stage kind="page">
        <div className="sc-ov-row-demo">
          <Win name="win-tall" height={300} />
          <Win name="win-short" height={150} />
        </div>
      </Stage>
    </Group>
  );
}
