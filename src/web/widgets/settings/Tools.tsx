import { useEffect } from 'react';
import { Row } from '@luoli/ui/controls';
import { useGlide } from '@luoli/ui/scroll';
import type { SettingsService, SettingsToolGroup } from '../../../server/types';
import { refreshInfo } from '../../model/settings';
import { useToolsData } from '../../model/tools';
import { groupStatus, serviceQuota, serviceStatus } from '../../model/tools-rules';
import { usePick } from './pick';
import { GroupSwitch, Mark, ServiceSwitch } from './ToolDetail';

/* 「工具与服务」的中栏：两节。工具一组一行（照接口的 toolGroups），服务一个一行（照接口的 services）；整行能点（点了选中、开右栏），开关除外。
   整行能点的做法同 Telegram 的四项：名称是一个按钮，它的 ::after 盖满整行；开关叠在它上面（样式里 .st-item）。
   一切照接口画，不认具体的插件名、服务名、工具名。右栏在 ToolDetail.tsx。 */

function GroupRow({ g }: { g: SettingsToolGroup }) {
  const data = useToolsData();
  const pick = usePick({ t: 'tool', id: g.id });
  const st = groupStatus(g, data);
  return (
    <Row
      role="listitem"
      className="st-item"
      selected={pick.picked}
      title={
        <button
          type="button"
          className="st-hit"
          data-pick={pick.mark}
          aria-pressed={pick.picked}
          onClick={pick.onPick}
        >
          {g.title}
          {g.tools.map((t) => (
            <code key={t} className="st-code">
              {t}
            </code>
          ))}
        </button>
      }
      sub={g.desc}
      side={
        <>
          <Mark text={st.text} warn={st.warn} />
          <GroupSwitch g={g} />
        </>
      }
    />
  );
}

function ServiceRow({ s }: { s: SettingsService }) {
  const data = useToolsData();
  const pick = usePick({ t: 'service', name: s.name });
  const st = serviceStatus(s, data);
  const quota = serviceQuota(s, data);
  return (
    <Row
      role="listitem"
      className="st-item"
      selected={pick.picked}
      title={
        <button
          type="button"
          className="st-hit"
          data-pick={pick.mark}
          aria-pressed={pick.picked}
          onClick={pick.onPick}
        >
          {s.title}
          <code className="st-code">{s.name}</code>
        </button>
      }
      sub={s.summary}
      side={
        <>
          {quota && <span className="st-reqs">{quota.text}</span>}
          <Mark text={st.text} warn={st.warn} />
          <ServiceSwitch s={s} />
        </>
      }
    />
  );
}

export function ToolsMiddle() {
  const data = useToolsData();
  // 今天的请求数、工具的调用数只在取的时候更新：打开这个分组悄悄再取一次
  useEffect(() => void refreshInfo(), []);
  const groups = useGlide<HTMLDivElement>('.ll-row');
  const services = useGlide<HTMLDivElement>('.ll-row');
  return (
    <>
      {data.groups.length > 0 && (
        <section className="st-sec">
          <header className="st-sec-h">
            <h4>工具</h4>
          </header>
          <div className="st-card st-list" role="list" aria-label="工具" ref={groups.list}>
            <i className="ll-glide" ref={groups.glide} aria-hidden="true" />
            {data.groups.map((g) => (
              <GroupRow key={g.id} g={g} />
            ))}
          </div>
        </section>
      )}
      {data.services.length > 0 && (
        <section className="st-sec">
          <header className="st-sec-h">
            <h4>服务</h4>
          </header>
          <div className="st-card st-list" role="list" aria-label="服务" ref={services.list}>
            <i className="ll-glide" ref={services.glide} aria-hidden="true" />
            {data.services.map((s) => (
              <ServiceRow key={s.name} s={s} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
