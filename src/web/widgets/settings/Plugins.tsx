import { useEffect, useLayoutEffect, useRef } from 'react';
import { Code, Tag } from '@luoli/ui/controls';
import { motionOn } from '@luoli/ui/motion';
import type { SettingsPlugin } from '../../../server/types';
import { SLOW } from '../../lib/debug';
import { togglePlugin, usePluginsUi, watchPlugin } from '../../model/plugins';
import {
  groupOfTool,
  pluginItems,
  pluginReason,
  pluginStatus,
  pluginTitle,
  registeredNote,
  rowFailure,
  serviceCredsTitle,
  shownRegistered,
  sourceText,
} from '../../model/plugins-rules';
import type { Registered } from '../../model/plugins-rules';
import { useSettings } from '../../model/settings';
import { useToolsData } from '../../model/tools';
import { fieldOfItem, groupProbeTool } from '../../model/tools-rules';
import { CredsBar, CredsSection, ServiceCredsSection } from './Creds';
import { ErrText, Row, SecBlock } from './parts';
import { pickOf } from './pick';
import { SettingRow } from './rows';
import { PageHead, usePageActive } from './Stage';
import {
  Codes,
  LampRow,
  NoteCard,
  Parts,
  SayBlock,
  SwitchState,
  ValueRow,
  useCalm,
  useLiveSwitch,
} from './tool-parts';
import type { Lamp, StateView } from './tool-parts';

/* 插件（ADR-0030）：列表里的一行，和点进去的详情（凭据、参数、它注册的工具和服务和指令）。
   数据在 model/settings.ts（plugins），操作在 model/plugins.ts。一切照接口画，不认具体的插件名、服务名、工具名 */

const shows = (el: Element | null): boolean => {
  const page = el?.closest('.set-page');
  if (!el || !page) return !!el;
  const a = el.getBoundingClientRect();
  const b = page.getBoundingClientRect();
  return a.bottom > b.top && a.top < b.bottom;
};

/** 一个插件的开关和状态：列表的行、详情的标题栏是同一个 */
function usePluginSwitch(p: SettingsPlugin) {
  const { items } = useSettings();
  const ui = usePluginsUi();
  const want = ui.want[p.id];
  const now = pluginStatus(p, items, { want });
  const told = useCalm(now, !!now.spin);
  const active = usePageActive();
  const place = useRef<HTMLSpanElement>(null);
  useEffect(
    () => (active ? watchPlugin(p.id, () => shows(place.current)) : undefined),
    [active, p.id],
  );
  const { ctl } = useLiveSwitch({
    id: 'p:' + p.id,
    label: `安装${pluginTitle(p)}`,
    on: now.on,
    locked: now.locked,
    busy: want !== undefined,
    onToggle: (on) => togglePlugin(p, on),
    ref: place,
  });
  const lamp: Lamp = told.spin ? 'busy' : told.warn ? 'warn' : told.on ? 'ok' : 'off';
  const view: StateView | null = ui.fresh[p.id]
    ? { kind: 'done', text: '已安装' }
    : told.spin
      ? { kind: 'wait', text: told.text }
      : told.text
        ? { kind: told.warn ? 'warn' : 'dim', text: told.text }
        : null;
  return { ctl, lamp, view };
}

export function PluginRow({ p }: { p: SettingsPlugin }) {
  const { ctl, lamp, view } = usePluginSwitch(p);
  const failure = rowFailure(p, usePluginsUi().failed[p.id]);
  return (
    <LampRow
      lamp={lamp}
      name={pluginTitle(p)}
      tags={
        <>
          {p.title !== undefined && <Code>{p.name}</Code>}
          {p.source === 'data' && <Tag>{sourceText(p.source)}</Tag>}
        </>
      }
      desc={p.description}
      pick={pickOf({ t: 'plugin', id: p.id })}
      error={failure && <ErrText>{failure}</ErrText>}
    >
      <SwitchState view={view} />
      {ctl}
    </LampRow>
  );
}

/* ---------- 它注册的东西 ---------- */

/** 工具、服务：点了到那一组、那个服务的详情 */
function Jumps({ title, r }: { title: '工具' | '服务'; r: Registered }) {
  const data = useToolsData();
  const list =
    title === '工具'
      ? r.tools.map((name) => {
          const group = groupOfTool(data.groups, name);
          return {
            name,
            text: data.tools.find((t) => t.name === name)?.title,
            pick: group && pickOf({ t: 'tool', id: group.id }),
          };
        })
      : r.services.map((name) => {
          const service = data.services.find((x) => x.name === name);
          return { name, text: service?.title, pick: service && pickOf({ t: 'service', name }) };
        });
  return (
    <SecBlock title={title}>
      {list.map(({ name, text, pick }) => (
        <Row key={name} name={text ?? name} tags={<Code>{name}</Code>} pick={pick} />
      ))}
    </SecBlock>
  );
}

const Commands = ({ list }: { list: Registered['commands'] }) => (
  <SecBlock title="指令">
    {list.map((c) => (
      <ValueRow key={c.name} code name={`/${c.name}`}>
        {c.description}
      </ValueRow>
    ))}
  </SecBlock>
);

/* ---------- 详情 ---------- */

const SWAP_MS = 220;
/** 装好、卸掉、装不上：下面的内容整块换了，淡入。key 变了才算；返回的 ref 给装着这几块的那一层 */
function useSwapFade(key: string) {
  const el = useRef<HTMLDivElement>(null);
  const was = useRef(key);
  useLayoutEffect(() => {
    if (was.current === key) return;
    was.current = key;
    if (!motionOn()) return;
    for (const block of el.current!.querySelectorAll(':scope > :is(.set-cols, .set-colpart)'))
      block.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: SWAP_MS * SLOW,
        easing: 'ease-out',
      });
  }, [key]);
  return el;
}

export function PluginDetail({ id }: { id: string }) {
  const p = useSettings().plugins.find((x) => x.id === id);
  return p ? <PluginBody p={p} /> : null;
}

function PluginBody({ p }: { p: SettingsPlugin }) {
  const { items } = useSettings();
  const data = useToolsData();
  const ui = usePluginsUi();
  const { ctl, view } = usePluginSwitch(p);
  const { plain, byService, params } = pluginItems(p, items);
  const reason = pluginReason(p, ui.failed[p.id]);
  const note = registeredNote(p, ui.ran[p.id]);
  const r = shownRegistered(p, ui.ran[p.id]);
  const group = data.groups.find((g) => g.plugin === p.name);
  const probe = group && groupProbeTool(group, data);
  const hasCreds = plain.length + byService.length > 0;
  const tools = r && r.tools.length > 0 && <Jumps key="tools" title="工具" r={r} />;
  const body = useSwapFade(`${!!r} ${reason ?? ''}`);
  return (
    <>
      <PageHead title={pluginTitle(p)}>
        {p.title !== undefined && <Code>{p.name}</Code>}
        <Tag>{sourceText(p.source)}</Tag>
        {ctl}
        <SwitchState view={view} dot />
      </PageHead>
      <div className="set-in" ref={body}>
        {reason && <NoteCard tone="danger">{reason}</NoteCard>}
        {p.description && <p className="set-lead">{p.description}</p>}
        <Parts
          left={[
            plain.length > 0 && <CredsSection key="plain" creds={plain} probeT={probe} />,
            ...byService.map((g) => {
              const service = data.services.find((x) => x.name === g.service);
              return (
                <ServiceCredsSection
                  key={g.service}
                  service={service ?? { name: g.service, testable: false }}
                  title={serviceCredsTitle(
                    plain.length === 0 && byService.length === 1,
                    service?.title ?? g.service,
                  )}
                />
              );
            }),
            r && r.services.length > 0 && <Jumps key="services" title="服务" r={r} />,
            hasCreds && tools,
          ]}
          right={[
            params.length > 0 && (
              <SecBlock key="params" title="参数">
                {params.map((i) => (
                  <SettingRow key={i.name} f={fieldOfItem(i)} />
                ))}
              </SecBlock>
            ),
            !hasCreds && tools,
            r && r.commands.length > 0 && <Commands key="commands" list={r.commands} />,
            r && r.modules.length > 0 && (
              <SecBlock key="modules" title="用到的核心服务模块">
                <Codes list={r.modules} />
              </SecBlock>
            ),
            note && <SayBlock key="note">{note}</SayBlock>,
          ]}
        />
      </div>
      <CredsBar
        creds={plain}
        probeT={probe}
        services={byService.map((g) => g.service)}
        plugin={p.id}
      />
    </>
  );
}
