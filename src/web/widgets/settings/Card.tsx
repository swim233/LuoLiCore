import { Badge, Chevron, RowButton } from '@luoli/ui/controls';
import { Pane, useGlide } from '@luoli/ui/scroll';
import {
  draftsText,
  entrySub,
  entryTarget,
  groupSummary,
  thumbText,
  unreadText,
} from '../../model/card-rules';
import type { CardData } from '../../model/card-rules';
import { draftCount, draftTotal, useDraftCount, useDraftTotal } from '../../model/drafts';
import { link, useLinkPhase } from '../../model/link';
import { prompts, usePrompts } from '../../model/prompts';
import { serviceInfo, useMinuteNow, useStartedAt } from '../../model/service';
import { settings, useSettings } from '../../model/settings';
import { settingsNav, viewGroup } from '../../model/settings-nav';
import type { WidgetHandle } from '../types';
import { Appearance } from './Appearance';
import { GROUPS } from './schema';

/* 设置的桌面卡片：最上面一行入口，然后是「外观」的几项（紧凑的样子），再往下是「核心服务」「只读」各分组的入口。
   入口下面一行摘要、有草稿时写草稿数加数字徽标（model/card-rules.ts）；点入口进全屏的那个分组。
   设置没读到时入口写「加载中…」「设置读取失败」「与核心服务的连接中断」，各分组入口只写分组名。
   缩成胶囊时右边那一行字由 cardThumb 算（有草稿时草稿数，平时「模型 …」）。 */

/** 现在手里的设置、提示词、服务信息（不在组件里时用，比如胶囊上的字） */
export function cardData(now: number): CardData {
  const s = settings.get();
  const p = prompts.get();
  return {
    items: s.items,
    prompts: p.items,
    promptsReady: p.load === 'ready',
    tools: s.tools,
    services: s.services,
    startedAt: serviceInfo.get().startedAt,
    now,
    down: link.get().phase === 'down',
  };
}

/** 胶囊右边的字 */
export function cardThumb(): string {
  const down = link.get().phase === 'down';
  const unread = unreadText(settings.get().load, down);
  if (unread) return unread;
  return thumbText(cardData(Date.now()), draftTotal()) ?? '核心服务的设置';
}

/** 左边「核心服务」「只读」两段的分组，照左边的先后 */
const LINKED = GROUPS.filter((g) => g.scope !== 'browser');
const ORDER = GROUPS.map((g) => g.id);

function open(handle: WidgetHandle, group: string) {
  viewGroup(group);
  handle.openFull();
}

function GroupLink({
  id,
  name,
  data,
  handle,
}: {
  id: string;
  name: string;
  data: CardData | null;
  handle: WidgetHandle;
}) {
  const n = useDraftCount(id);
  const sub = n > 0 ? draftsText(n) : data ? groupSummary(id, data) : undefined;
  return (
    <RowButton
      role="listitem"
      className="st-link"
      title={name}
      sub={sub}
      side={
        <>
          {n > 0 && (
            <Badge tone="accent" aria-label={draftsText(n)}>
              {n}
            </Badge>
          )}
          <Chevron />
        </>
      }
      onClick={() => open(handle, id)}
    />
  );
}

export function SettingsCard({ handle }: { handle: WidgetHandle }) {
  const s = useSettings();
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const now = useMinuteNow();
  const startedAt = useStartedAt();
  const total = useDraftTotal();
  const glide = useGlide('.ll-row');
  const unread = unreadText(s.load, down);
  const data: CardData | null = unread
    ? null
    : {
        items: s.items,
        prompts: p.items,
        promptsReady: p.load === 'ready',
        tools: s.tools,
        services: s.services,
        startedAt,
        now,
        down,
      };
  return (
    <Pane>
      <div className="skel ll-pane-sc">
        <RowButton
          className="st-entry ll-inset"
          title="核心服务的设置"
          sub={unread ?? (data ? entrySub(data, total) : undefined)}
          side={
            <>
              {total > 0 && (
                <Badge tone="accent" aria-label={draftsText(total)}>
                  {total}
                </Badge>
              )}
              <Chevron />
            </>
          }
          onClick={() => {
            const drafts = Object.fromEntries(ORDER.map((id) => [id, draftCount(id)]));
            open(handle, entryTarget(ORDER, drafts, settingsNav.get().group));
          }}
        />
        <section className="skel-live ll-inset" aria-label="外观">
          <b>外观</b>
          <Appearance compact />
        </section>
        <div
          className="st-links"
          role="list"
          aria-label="核心服务的设置"
          ref={(el) => void (glide.list.current = el)}
        >
          <i
            className="ll-glide"
            ref={(el) => void (glide.glide.current = el)}
            aria-hidden="true"
          />
          {LINKED.map((g) => (
            <GroupLink key={g.id} id={g.id} name={g.name} data={data} handle={handle} />
          ))}
        </div>
      </div>
    </Pane>
  );
}
