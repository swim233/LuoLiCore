import { useEffect } from 'react';
import { Code } from '@luoli/ui/controls';
import { SetRow } from '@luoli/ui/layout';
import type { SettingsService, SettingsToolGroup } from '../../../server/types';
import { refreshInfo } from '../../model/settings';
import { useToolsData } from '../../model/tools';
import { groupStatus, serviceQuota, serviceStatus } from '../../model/tools-rules';
import { SecBlock } from './parts';
import { PluginsSection } from './Plugins';
import { usePick } from './pick';
import { GroupSwitch, Mark, ServiceSwitch } from './ToolDetail';

/* 「工具与服务」的中栏：三节，最前面是「插件」（Plugins.tsx），然后是工具和服务两节。工具一组一行（照接口的 toolGroups），服务一个一行（照接口的 services）：库的设置行，名称后面跟工具名、服务名的代码标签，
   下面是说明，右边是状态和开关（一律靠右）；整行能点（点了选中、开右栏），开关除外。
   整行能点的做法同 Telegram 点开才能改的几项：名称是一个按钮，它的 ::after 盖满整行；右边的状态和开关叠在它上面，只有开关接鼠标（样式里 .set-swrow）。
   一切照接口画，不认具体的插件名、服务名、工具名。右栏在 ToolDetail.tsx。 */

function GroupRow({ g }: { g: SettingsToolGroup }) {
  const data = useToolsData();
  const pick = usePick({ t: 'tool', id: g.id });
  const st = groupStatus(g, data);
  return (
    <SetRow
      role="listitem"
      className="set-pickrow set-swrow"
      name={
        <>
          {g.title}
          {g.tools.map((t) => (
            <Code key={t}>{t}</Code>
          ))}
        </>
      }
      desc={g.desc}
      selected={pick.picked}
      onName={pick.onPick}
      data-pick={pick.mark}
    >
      <Mark text={st.text} warn={st.warn} />
      <GroupSwitch g={g} />
    </SetRow>
  );
}

function ServiceRow({ s }: { s: SettingsService }) {
  const data = useToolsData();
  const pick = usePick({ t: 'service', name: s.name });
  const st = serviceStatus(s, data);
  const quota = serviceQuota(s, data);
  return (
    <SetRow
      role="listitem"
      className="set-pickrow set-swrow"
      name={
        <>
          {s.title}
          <Code>{s.name}</Code>
        </>
      }
      desc={s.summary}
      selected={pick.picked}
      onName={pick.onPick}
      data-pick={pick.mark}
    >
      {quota && <span className="st-reqs">{quota.text}</span>}
      <Mark text={st.text} warn={st.warn} />
      <ServiceSwitch s={s} />
    </SetRow>
  );
}

export function ToolsMiddle() {
  const data = useToolsData();
  // 今天的请求数、工具的调用数只在取的时候更新：打开这个分组悄悄再取一次
  useEffect(() => void refreshInfo(), []);
  return (
    <>
      <PluginsSection />
      {data.groups.length > 0 && (
        <SecBlock title="工具">
          <div className="set-rows" role="list" aria-label="工具">
            {data.groups.map((g) => (
              <GroupRow key={g.id} g={g} />
            ))}
          </div>
        </SecBlock>
      )}
      {data.services.length > 0 && (
        <SecBlock title="服务">
          <div className="set-rows" role="list" aria-label="服务">
            {data.services.map((s) => (
              <ServiceRow key={s.name} s={s} />
            ))}
          </div>
        </SecBlock>
      )}
    </>
  );
}
