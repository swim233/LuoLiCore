import { useEffect } from 'react';
import { Button, Dot } from '@luoli/ui/controls';
import { changedRows, restoredText, restoreProblemText, rowName } from '../../model/changed-rules';
import type { ChangedRow } from '../../model/changed-rules';
import {
  dateTimeText,
  settingsFilePath,
  startupRows,
  stateText,
  telegramLine,
} from '../../model/info-rules';
import { useLinkPhase } from '../../model/link';
import { usePrompts } from '../../model/prompts';
import { clearRestoreErrors, restoreRow, useRestoring } from '../../model/restore';
import { useMinuteNow, useStartedAt } from '../../model/service';
import { refreshInfo, useSettings } from '../../model/settings';
import { status, useStatus } from '../../model/status';
import { useAssistant } from '../../model/who';
import { toast } from '../../state/ui';
import { ErrLine } from './rows';
import { CHANGED_LAYOUT, PROMPT_COPY, STARTUP_LABELS } from './schema';

/* 只读的「运行信息」分组（核心服务的状态、在面板中修改过的项和恢复、启动项；「工具与服务」从 ADR-0023 起能改了，在 Tools.tsx、ToolDetail.tsx）。
   数据来自 GET /api/settings 的 startup（model/settings.ts，打开分组时悄悄再取一次）和面板已有的服务状态（hello、status 事件）；
   表里列什么、字怎么写是纯逻辑（model/info-rules.ts、changed-rules.ts）。字照 .grill/settings/copy-final.json，定稿里没有的见第 9 步的回报。 */

/* ---------- 运行信息 ---------- */

function Runtime() {
  const s = useSettings();
  const startedAt = useStartedAt();
  const now = useMinuteNow();
  const snap = useStatus();
  const down = useLinkPhase() === 'down';
  const { username } = useAssistant();
  const tg = telegramLine({
    enabled: snap.tgEnabled,
    online: status.online,
    username,
    lastOnlineAt: status.lastOnlineAt,
  });
  const file = settingsFilePath(s.startup);
  return (
    <div className="st-card">
      <div className="st-info-row">
        <span>状态</span>
        <span>
          <Dot tone={down ? 'danger' : 'ok'} /> {stateText(startedAt, now, down)}
        </span>
      </div>
      {startedAt !== null && (
        <div className="st-info-row">
          <span>启动时间</span>
          <span>{dateTimeText(startedAt)}</span>
        </div>
      )}
      <div className="st-info-row">
        <span>Telegram</span>
        <span>
          <Dot tone={tg.tone} /> {tg.text}
        </span>
      </div>
      {file !== undefined && (
        <div className="st-info-row">
          <span>面板的设置</span>
          <span className="st-mono">{file}</span>
        </div>
      )}
    </div>
  );
}

/** 点「恢复」：成功后底部提示带「撤销」（密钥没有）；没成功时原因写在这一行下面 */
async function restore(row: ChangedRow) {
  const out = await restoreRow(row);
  if (!out?.ok) return;
  const undo = out.undo;
  toast(
    restoredText(row),
    undo ? { action: { label: '撤销', onClick: () => void undo() } } : undefined,
  );
}

/** 在面板中修改过的项：值的来历只在这里看，也只在这里恢复（行上不标）。项、当前的值、恢复为、「恢复」钮 */
function Changed() {
  const s = useSettings();
  const p = usePrompts();
  const r = useRestoring();
  const down = useLinkPhase() === 'down';
  const rows = changedRows(
    CHANGED_LAYOUT,
    s.items,
    p.load === 'ready' ? p.items : [],
    (id) => PROMPT_COPY[id]?.name ?? id,
    { services: s.services, tools: s.tools, toolGroups: s.toolGroups },
  );
  if (!rows.length) {
    return (
      <div className="st-card">
        <p className="st-none">尚无在面板中修改过的项。各项取 .env 中的值，未设置的取默认值。</p>
      </div>
    );
  }
  return (
    <div className="st-card st-changed" role="table" aria-label="在面板中修改过的项">
      <div className="st-changed-row st-changed-head" role="row">
        <span role="columnheader">项</span>
        <span role="columnheader">当前的值</span>
        <span role="columnheader">恢复为</span>
        <span role="columnheader" />
      </div>
      {rows.map((row) => {
        const problem = r.errors[row.key];
        return (
          <div className="st-changed-item" key={row.key}>
            <div className="st-changed-row" role="row">
              <span role="cell" title={`${row.group} ${row.label}`}>
                <span className="st-changed-g">{row.group}</span>
                {row.label}
              </span>
              <span role="cell" title={row.now}>
                {row.now}
              </span>
              <span role="cell" title={row.to}>
                {row.to}
              </span>
              <span role="cell">
                <Button
                  size="sm"
                  disabled={down || !!r.busy[row.key]}
                  aria-label={`恢复 ${rowName(row)}`}
                  onClick={() => void restore(row)}
                >
                  恢复
                </Button>
              </span>
            </div>
            {problem && <ErrLine>{restoreProblemText(problem)}</ErrLine>}
          </div>
        );
      })}
    </div>
  );
}

function Startup() {
  const s = useSettings();
  const rows = startupRows(s.startup, STARTUP_LABELS, s.items);
  return (
    <>
      <div className="st-card">
        {rows.map((x) => (
          <div className="st-info-row" key={x.name}>
            <span>{x.label}</span>
            <span className="st-mono">{x.value}</span>
            <code className="st-path">{x.name}</code>
          </div>
        ))}
      </div>
      <p className="st-foot">以上各项仅在启动时读取。修改时请编辑 .env，然后重启核心服务。</p>
    </>
  );
}

export function AboutBody() {
  useEffect(() => void refreshInfo(), []);
  // 离开这个分组时，没恢复成的红字清掉
  useEffect(() => clearRestoreErrors, []);
  return (
    <>
      <section className="st-sec">
        <header className="st-sec-h">
          <h4>核心服务</h4>
        </header>
        <Runtime />
      </section>
      <section className="st-sec">
        <header className="st-sec-h">
          <h4>在面板中修改过的项</h4>
          <span>优先使用配置文件中的值</span>
        </header>
        <Changed />
      </section>
      <section className="st-sec">
        <header className="st-sec-h">
          <h4>启动项</h4>
        </header>
        <Startup />
      </section>
    </>
  );
}
