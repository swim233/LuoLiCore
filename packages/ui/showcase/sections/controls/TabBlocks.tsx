import { useState } from 'react';
import { Count, Dot, Tab, TabList, TabPanel, Tabs } from '../../../src/controls';
import { IconArrange, IconEye, IconSearch } from '../../../src/icons';
import { Stage } from '../../components/Stage';
import { Group, Matrix, useStageKind } from './shared';

/* 「标签页」一块：「此刻」的会话标签、全屏的部件切换栏、设置的侧栏 */

const SESSIONS = [
  ['a', '星空观测站'],
  ['b', '周末打球'],
  ['c', '读书会'],
] as const;
const NAV = ['外观', '人设', '内置提示词', '白名单'] as const;
const FS_TABS = [
  ['会话', IconSearch],
  ['对话', IconEye],
  ['整理', IconArrange],
] as const;

export function TabsBlock() {
  const kind = useStageKind();
  const [on, setOn] = useState('a');
  const [off, setOff] = useState('a');
  return (
    <Group id="ctl-tabs">
      <Stage kind={kind}>
        <div className="sc-tabs-demos">
          <div data-demo="tabs-focus-off-wrap">
            <span className="sc-stage-tag">
              默认 · 当前项：<b data-demo-count="tabs-off">{off}</b>
            </span>
            <Tabs value={off} onValueChange={(v) => setOff(String(v))}>
              <TabList aria-label="默认" data-demo="tabs-focus-off">
                {SESSIONS.map(([v, t]) => (
                  <Tab key={v} value={v}>
                    {t}
                  </Tab>
                ))}
              </TabList>
              {SESSIONS.map(([v, t]) => (
                <TabPanel key={v} value={v} className="sc-tab-panel">
                  {t}的内容
                </TabPanel>
              ))}
            </Tabs>
          </div>
          <div data-demo="tabs-focus-on-wrap">
            <span className="sc-stage-tag">
              activateOnFocus · 当前项：<b data-demo-count="tabs-on">{on}</b>
            </span>
            <Tabs value={on} onValueChange={(v) => setOn(String(v))}>
              <TabList activateOnFocus aria-label="走到就选中" data-demo="tabs-focus-on">
                {SESSIONS.map(([v, t]) => (
                  <Tab key={v} value={v}>
                    <Dot tone="ok" />
                    {t}
                  </Tab>
                ))}
              </TabList>
            </Tabs>
          </div>
          <div data-demo="tabs-md-wrap">
            <span className="sc-stage-tag">药丸加图标（顶栏中间）</span>
            <Tabs defaultValue="会话">
              <TabList aria-label="药丸" data-demo="tabs-md">
                {FS_TABS.map(([t, Icon]) => (
                  <Tab key={t} value={t}>
                    <Icon />
                    {t}
                  </Tab>
                ))}
              </TabList>
            </Tabs>
          </div>
          <div data-demo="tabs-row-wrap">
            <span className="sc-stage-tag">row（右栏：记忆、任务、信息）</span>
            <div className="sc-m-sidebox">
              <Tabs defaultValue="记忆">
                <TabList variant="row" aria-label="右栏" data-demo="tabs-row">
                  <Tab value="记忆">
                    记忆<Count>12</Count>
                  </Tab>
                  <Tab value="任务">
                    任务<Count>3</Count>
                  </Tab>
                  <Tab value="信息">信息</Tab>
                </TabList>
              </Tabs>
            </div>
          </div>
          <div data-demo="tabs-side-wrap">
            <span className="sc-stage-tag">侧栏</span>
            <div className="sc-m-sidebox">
              <Tabs defaultValue="外观" orientation="vertical">
                <TabList variant="side" aria-label="侧栏" data-demo="tabs-side">
                  {NAV.map((t) => (
                    <Tab key={t} value={t}>
                      {t}
                    </Tab>
                  ))}
                </TabList>
              </Tabs>
            </div>
          </div>
          <div data-demo="tabs-nav-wrap">
            <span className="sc-stage-tag">nav 加 .ll-tab</span>
            <nav className="ll-tabs-list" aria-label="切换部件" data-demo="tabs-nav">
              <button type="button" className="ll-tab" aria-current="true">
                <IconSearch />
                会话
              </button>
              <button type="button" className="ll-tab" aria-current="false">
                <IconEye />
                对话
              </button>
            </nav>
          </div>
        </div>
      </Stage>
      <h4 className="sc-h4">状态</h4>
      <Matrix
        name="tabs"
        rows={[
          ['md', '药丸 · 32'],
          ['sm', '药丸 sm · 26'],
          ['row', 'row'],
          ['side', '侧栏'],
        ]}
        cols={[
          ['normal', '平常'],
          ['hover', '悬停'],
          ['selected', '选中'],
          ['focus', '键盘焦点'],
        ]}
        render={(row, col) => (
          <div
            className="ll-tabs-list"
            data-variant={row === 'side' || row === 'row' ? row : undefined}
            style={row === 'side' || row === 'row' ? { width: 160 } : undefined}
          >
            <button
              type="button"
              className={`ll-tab ${col === 'hover' ? 'sc-hover' : ''} ${col === 'focus' ? 'sc-focus' : ''}`}
              data-size={row === 'sm' ? 'sm' : undefined}
              aria-selected={col === 'selected'}
              role="tab"
            >
              {row === 'md' && <IconSearch />}
              {row === 'side' ? '外观' : row === 'row' ? '记忆' : '星空观测站'}
              {row === 'row' && <Count>12</Count>}
            </button>
          </div>
        )}
      />
    </Group>
  );
}
