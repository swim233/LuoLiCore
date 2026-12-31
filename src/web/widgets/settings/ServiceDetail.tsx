import type { SettingsService } from '../../../server/types';
import { credItems } from '../../model/service-creds';
import { useToolsData } from '../../model/tools';
import { fieldOfItem, monitorLine, serviceItems, serviceQuota } from '../../model/tools-rules';
import { CredsBar, ServiceCredsSection } from './Creds';
import { FromPlugin } from './FromPlugin';
import { INTERVAL_SLIDE } from './num/rules';
import { SecBlock } from './parts';
import { SettingRow } from './rows';
import { PageHead } from './Stage';
import { NoteCard, Parts, SayBlock, SwitchState, Usage, ValueRow } from './tool-parts';
import { useServiceSwitch } from './Tools';

/* 一个服务的详情（ADR-0023）：左边是凭据和在用它的监听任务，右边是用量、限制和它的接口 */

export function ServiceDetail({ name }: { name: string }) {
  const s = useToolsData().services.find((x) => x.name === name);
  return s ? <ServiceBody s={s} /> : null;
}

function ServiceBody({ s }: { s: SettingsService }) {
  const data = useToolsData();
  const { st, ctl, late } = useServiceSwitch(s);
  const quota = serviceQuota(s, data);
  const caps = serviceItems(data.items, s.name, 'max-requests');
  const intervals = serviceItems(data.items, s.name, 'min-interval');
  const endpoints = s.endpointList ?? [];
  const monitors = monitorLine(s.monitorTasks);
  return (
    <>
      <PageHead title={s.title}>
        <FromPlugin plugin={s.plugin} />
        {ctl}
        <SwitchState
          dot
          view={
            late
              ? { kind: 'wait' }
              : st.warn
                ? null
                : { kind: st.tag === '已安装' ? 'ok' : 'dim', text: st.tag }
          }
        />
      </PageHead>
      <div className="set-in">
        {st.warn && <NoteCard tone="warn">{st.text}</NoteCard>}
        {s.summary && <p className="set-lead">{s.summary}</p>}
        <Parts
          left={[
            credItems(s.name).length > 0 && <ServiceCredsSection key="creds" service={s} />,
            monitors !== undefined && (
              <SayBlock key="monitors" title="监听任务">
                {monitors}
              </SayBlock>
            ),
          ]}
          right={[
            quota && (
              <SecBlock key="usage" title="用量">
                <Usage q={quota} />
              </SecBlock>
            ),
            caps.length + intervals.length > 0 && (
              <SecBlock key="limits" title="限制">
                {caps.map((i) => (
                  <SettingRow key={i.name} f={fieldOfItem(i)} />
                ))}
                {intervals.map((i) => (
                  <SettingRow key={i.name} f={fieldOfItem(i)} slide={INTERVAL_SLIDE} />
                ))}
              </SecBlock>
            ),
            endpoints.length > 0 && (
              <SecBlock key="endpoints" title="接口">
                {endpoints.map((e) => (
                  <ValueRow key={e.id} name={e.title}>
                    <span className="set-mono">{e.id}</span>
                  </ValueRow>
                ))}
              </SecBlock>
            ),
          ]}
        />
      </div>
      <CredsBar services={[s.name]} />
    </>
  );
}
