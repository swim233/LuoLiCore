import { Code } from '@luoli/ui/controls';
import type { SettingsTool, SettingsToolGroup } from '../../../server/types';
import { isValueItem } from '../../model/settings-rules';
import { toggleTool, useToolsData, useToolsUi } from '../../model/tools';
import {
  callsLine,
  fieldOfItem,
  groupCredentials,
  groupParams,
  groupProbeTool,
  groupQuotas,
  groupTools,
  toolSwitch,
  toolSwitchName,
} from '../../model/tools-rules';
import { CredsBar, CredsSection } from './Creds';
import { FromPlugin } from './FromPlugin';
import { HistoryBar, HistorySection } from './History';
import { MemorySharingSection } from './MemorySharing';
import { Row, SecBlock } from './parts';
import { SettingRow } from './rows';
import { HISTORY_GROUP, TOOL_GROUP_FIELDS } from './schema';
import { PageHead } from './Stage';
import { Explain, NoteCard, Parts, SwitchState, Usage, useLiveSwitch } from './tool-parts';
import { useGroupSwitch } from './Tools';

/* 一组工具的详情（ADR-0023）：左边是凭据和参数（历史消息的语义检索、记忆的合并也在这里），右边是各个工具和今天的用量 */

/** 有总开关的组（记忆、图像描述生成）标题下面的一句：关掉总开关以后怎样；键是总开关的设置名 */
const MASTER_NOTES: Record<string, string> = {
  LUOLI_MEMORY: '关闭后不再读取和修改记忆，已有的记忆保留。',
  LUOLI_IMAGE_CAPTIONS:
    '关闭后，每次请求都发送图片的原图，不再生成描述，也不提供「查看原图」；已有的描述保留。',
};

/** 发给模型的说明。worker 开着时创建、修改任务另有一份给 worker 的；合并了记忆时，记忆的工具在两种会话里各有一份 */
function Described({ tool }: { tool: SettingsTool }) {
  const { description, sharedDescription, workerDescription } = tool;
  if (description === undefined) return null;
  if (sharedDescription !== undefined) {
    return (
      <Explain label="发给模型的说明">
        <p className="set-explain-k">已合并的会话</p>
        <p>{sharedDescription}</p>
        <p className="set-explain-k">其他会话</p>
        <p>{description}</p>
      </Explain>
    );
  }
  return (
    <Explain label="发给模型的说明">
      <p>{description}</p>
      {workerDescription !== undefined && (
        <>
          <p className="set-explain-k">worker 使用的说明与此不同。</p>
          <Explain label="查看 worker 的说明">
            <p>{workerDescription}</p>
          </Explain>
        </>
      )}
    </Explain>
  );
}

/** 组里的一个工具。组里只有它一个、又没有总开关时，开关就是标题栏的那一个，这里不再放 */
function ToolRow({ g, tool, own }: { g: SettingsToolGroup; tool: SettingsTool; own: boolean }) {
  const data = useToolsData();
  const { on, locked } = toolSwitch(g, data, tool);
  const { late, ctl } = useLiveSwitch({
    id: 't:' + tool.name,
    label: tool.title,
    on,
    locked,
    busy: !!useToolsUi().busy['t:' + tool.name],
    onToggle: (next) => toggleTool(tool.name, next),
  });
  const has = own && toolSwitchName(data.items, tool.name) !== undefined;
  return (
    <Row
      className="set-tool"
      name={tool.title}
      tags={<Code>{tool.name}</Code>}
      error={<Described tool={tool} />}
    >
      {has && (
        <>
          <SwitchState view={late ? { kind: 'wait' } : null} />
          {ctl}
        </>
      )}
    </Row>
  );
}

export function ToolDetail({ id }: { id: string }) {
  const g = useToolsData().groups.find((x) => x.id === id);
  return g ? <GroupBody g={g} /> : null;
}

function GroupBody({ g }: { g: SettingsToolGroup }) {
  const data = useToolsData();
  const { st, ctl, view } = useGroupSwitch(g);
  const tools = groupTools(g, data);
  const creds = groupCredentials(g, data);
  const probe = groupProbeTool(g, data);
  // 核心服务自己的组带的设置项（记忆：切段时整理记忆）在插件的设置项前面；核心服务太旧、没有这一项时不出
  const params = [
    ...(TOOL_GROUP_FIELDS[g.id] ?? []).filter((f) => isValueItem(data.items[f.name])),
    ...groupParams(g, data).map(fieldOfItem),
  ];
  const quotas = groupQuotas(g, data);
  const calls = callsLine(g, data);
  const lead = (g.master && MASTER_NOTES[g.master]) ?? g.desc;
  const history = g.id === HISTORY_GROUP;
  return (
    <>
      <PageHead title={g.title}>
        <FromPlugin plugin={g.plugin} />
        {ctl}
        <SwitchState view={st.warn && view?.kind !== 'wait' ? null : view} dot />
      </PageHead>
      <div className="set-in">
        {st.warn && <NoteCard tone="warn">{st.text}</NoteCard>}
        {lead && <p className="set-lead">{lead}</p>}
        <Parts
          left={[
            history && <HistorySection key="history" g={g} />,
            g.id === 'memory' && <MemorySharingSection key="sharing" />,
            creds.length > 0 && <CredsSection key="creds" creds={creds} probeT={probe} />,
            params.length > 0 && (
              <SecBlock key="params" title="参数">
                {params.map((f) => (
                  <SettingRow key={f.name} f={f} />
                ))}
              </SecBlock>
            ),
          ]}
          right={[
            <SecBlock
              key="tools"
              title="工具"
              aside={calls && <span className="set-aside">{calls}</span>}
            >
              {tools.map((t) => (
                <ToolRow key={t.name} g={g} tool={t} own={tools.length > 1 || !!g.master} />
              ))}
              {quotas.map((q) => (
                <Usage key={q.title} q={q} />
              ))}
            </SecBlock>,
          ]}
        />
      </div>
      {history ? <HistoryBar /> : <CredsBar creds={creds} probeT={probe} />}
    </>
  );
}
