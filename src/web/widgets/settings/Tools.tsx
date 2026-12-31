import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Code, Tab, TabList, TabPanel, Tabs } from '@luoli/ui/controls';
import { motionOn } from '@luoli/ui/motion';
import { useStore } from '@luoli/ui/store';
import type { SettingsService, SettingsToolGroup } from '../../../server/types';
import { refreshInfo, useSettings } from '../../model/settings';
import { settingsNav, showTab } from '../../model/settings-nav';
import type { ToolTab } from '../../model/settings-nav-rules';
import { toggleGroup, toggleService, useToolsData, useToolsUi } from '../../model/tools';
import { groupStatus, serviceQuota, serviceStatus } from '../../model/tools-rules';
import { glide } from './glide';
import type { Glide } from './glide';
import { KeptRow } from './Kept';
import { SecBlock } from './parts';
import { pickOf } from './pick';
import { PluginRow } from './Plugins';
import { usePageActive } from './Stage';
import { LampRow, SwitchState, usageText, useLiveSwitch } from './tool-parts';
import type { Lamp, StateView } from './tool-parts';

/* 「工具与服务」的列表：插件、工具、服务三个分页。一切照接口画，不认具体的插件名、服务名、工具名；
   点进去的详情在 Plugins.tsx、Kept.tsx、ToolDetail.tsx、ServiceDetail.tsx */

interface Status {
  on: boolean;
  text?: string;
  warn?: boolean;
}
const lampOf = (st: Status): Lamp => (st.warn ? 'warn' : st.on ? 'ok' : 'off');
const viewOf = (st: Status, late: boolean): StateView | null =>
  late ? { kind: 'wait' } : st.text ? { kind: st.warn ? 'warn' : 'dim', text: st.text } : null;

/** 一组工具的开关和状态：列表的行和详情的标题栏是同一个 */
export function useGroupSwitch(g: SettingsToolGroup) {
  const st = groupStatus(g, useToolsData());
  const { late, ctl } = useLiveSwitch({
    id: 'g:' + g.id,
    label: g.title,
    on: st.on,
    locked: st.locked,
    busy: !!useToolsUi().busy['g:' + g.id],
    onToggle: (on) => toggleGroup(g, on),
  });
  return { st, ctl, view: viewOf(st, late) };
}

/** 一个服务的开关和状态。停用时有监听任务在用就先过确认框（在 Settings.tsx） */
export function useServiceSwitch(s: SettingsService) {
  const st = serviceStatus(s, useToolsData());
  const { late, ctl } = useLiveSwitch({
    id: 's:' + s.name,
    label: `启用${s.title}`,
    on: st.on,
    locked: st.locked,
    busy: !!useToolsUi().busy['s:' + s.name],
    onToggle: (on) => toggleService(s, on),
  });
  return { st, ctl, late, view: viewOf(st, late) };
}

function GroupRow({ g }: { g: SettingsToolGroup }) {
  const { st, ctl, view } = useGroupSwitch(g);
  return (
    <LampRow
      lamp={lampOf(st)}
      name={g.title}
      tags={g.tools.map((t) => (
        <Code key={t}>{t}</Code>
      ))}
      desc={g.desc}
      pick={pickOf({ t: 'tool', id: g.id })}
    >
      <SwitchState view={view} />
      {ctl}
    </LampRow>
  );
}

function ServiceRow({ s }: { s: SettingsService }) {
  const { st, ctl, view } = useServiceSwitch(s);
  const quota = serviceQuota(s, useToolsData());
  return (
    <LampRow
      lamp={lampOf(st)}
      name={s.title}
      tags={<Code>{s.name}</Code>}
      desc={s.summary}
      pick={pickOf({ t: 'service', name: s.name })}
    >
      {quota && st.on && !st.warn && (
        <span className="set-fact">
          {quota.title} {usageText(quota)}
        </span>
      )}
      <SwitchState view={view} />
      {ctl}
    </LampRow>
  );
}

/* ---------- 分页 ---------- */

const SLIDE = 24;
/** 换分页时，新的一页从点的那一边滑进来 */
function Panel({ at, children }: { at: number; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const was = useRef(at);
  const running = useRef<Glide | null>(null);
  const active = usePageActive();
  useLayoutEffect(() => {
    const from = was.current;
    was.current = at;
    const node = el.current;
    if (from === at || !node) return;
    node.closest('.set-page')?.scrollTo(0, 0);
    running.current?.cancel();
    if (!active || !motionOn()) return;
    running.current = glide(
      node,
      { left: Math.sign(at - from) * SLIDE, top: 0, opacity: 0 },
      { left: 0, top: 0, opacity: 1 },
    );
  }, [at]);
  return <div ref={el}>{children}</div>;
}

export function ToolsMiddle() {
  const { plugins, kept } = useSettings();
  const { groups, services } = useToolsData();
  // 今天的请求数、工具的调用数只在取的时候更新：打开这个分组悄悄再取一次
  useEffect(() => void refreshInfo(), []);
  const all: { id: ToolTab; name: string; rows: ReactNode[] }[] = [
    {
      id: 'plugins',
      name: '插件',
      rows: [
        ...plugins.map((p) => <PluginRow key={p.id} p={p} />),
        kept.length > 0 && <KeptRow key="kept" />,
      ].filter(Boolean),
    },
    { id: 'tools', name: '工具', rows: groups.map((g) => <GroupRow key={g.id} g={g} />) },
    { id: 'services', name: '服务', rows: services.map((s) => <ServiceRow key={s.name} s={s} />) },
  ];
  const tabs = all.filter((t) => t.rows.length > 0);
  const want = useStore(settingsNav, (s) => s.tab);
  const at = Math.max(
    0,
    tabs.findIndex((t) => t.id === want),
  );
  const cur = tabs[at];
  if (!cur) return null;
  return (
    <Tabs value={cur.id} onValueChange={(id) => showTab(id as ToolTab)}>
      <TabList className="set-tabs" aria-label="工具与服务" activateOnFocus>
        {tabs.map((t) => (
          <Tab key={t.id} value={t.id}>
            {t.name}
          </Tab>
        ))}
      </TabList>
      <TabPanel value={cur.id}>
        <Panel at={at}>
          <SecBlock key={cur.id}>{cur.rows}</SecBlock>
        </Panel>
      </TabPanel>
    </Tabs>
  );
}
