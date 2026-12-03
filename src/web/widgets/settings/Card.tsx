import { Badge, Chevron, RowButton, Switch } from '@luoli/ui/controls';
import { useMotionOn } from '@luoli/ui/motion';
import { Pane, useGlide } from '@luoli/ui/scroll';
import {
  draftsText,
  entrySub,
  entryTarget,
  groupSummary,
  heroOf,
  thumbText,
  unreadText,
  uptimeLine,
} from '../../model/card-rules';
import type { CardData } from '../../model/card-rules';
import { draftCount, draftTotal, useDraftCount, useDraftTotal } from '../../model/drafts';
import { link, useLinkPhase } from '../../model/link';
import { prompts, usePrompts } from '../../model/prompts';
import { serviceInfo, useMinuteNow, useStartedAt } from '../../model/service';
import { settings, useSettings } from '../../model/settings';
import { settingsNav, viewGroup } from '../../model/settings-nav';
import { chooseMotion, usePrefs } from '../../lib/prefs';
import { setFps } from '../../state/appearance';
import type { Form, WidgetHandle } from '../types';
import { Appearance } from './Appearance';
import { GROUPS } from './schema';

/* 设置的桌面卡片，分小、大两种形态（ViewProps.form）。两种形态都有主视觉：一行小字「模型」、下面模型名的大字、再下面一排小标签（群数、用户数，大形态再加唤醒词；
   有草稿时小形态整排换成草稿数；设置没读到时模型名的位置写那一句，没有小标签；字在 model/card-rules.ts 的 heroOf）。
   - 小形态（1×1，不滚动）：主视觉在上，底下一条细线、线下面两个开关「动画」「帧率显示」（真的开关，和全屏里「外观」是同一个状态）；
     点卡片别处进全屏，进哪个分组照入口的规矩（entryGroup）；
   - 大形态：主视觉加下面「入口、外观的几项、各分组的入口」（原来卡片的全部内容，自己一个窗格滚动）。宽而矮（2×1、通栏）时主视觉在左边、
     左下角一行「核心服务 · 已运行…」，内容在右边；高的（1×2、2×2）时主视觉是上面一条，内容在下面。排法靠容器查询（styles/settings-card.css）。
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

/** 点入口、点小形态的卡片进哪个分组：有草稿的第一个分组，没有草稿时上次看的，上次看的是「外观」或没看过时「模型」 */
export function entryGroup(): string {
  const drafts = Object.fromEntries(ORDER.map((id) => [id, draftCount(id)]));
  return entryTarget(ORDER, drafts, settingsNav.get().group);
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

/* 小形态底下的两个开关：和全屏里「外观」的「动画」「帧率显示」是同一个状态（lib/prefs.ts） */
function QuickSwitches() {
  const motion = useMotionOn();
  const fps = usePrefs((p) => p.fps);
  return (
    <div className="sx-sw w-q">
      <Switch label="动画" checked={motion} onChange={chooseMotion} />
      <Switch label="帧率显示" checked={fps} onChange={setFps} />
    </div>
  );
}

export function SettingsCard({ handle, form }: { handle: WidgetHandle; form: Form }) {
  const s = useSettings();
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const now = useMinuteNow();
  const startedAt = useStartedAt();
  const total = useDraftTotal();
  const glide = useGlide('.ll-row');
  const unread = unreadText(s.load, down);
  const small = form === 'small';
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
  const hero = heroOf(data, unread, total, small);
  const up = small ? undefined : uptimeLine(data);
  return (
    <div className="sx">
      <div className="sx-hero">
        <p className="sx-lab">模型</p>
        <h3
          className={'sx-model w-big' + (hero.note ? ' is-note' : '')}
          title={hero.note ? undefined : hero.model}
        >
          {hero.model}
        </h3>
        {hero.chips.length > 0 && (
          <div className="sx-chips w-up">
            {hero.chips.map((c) => (
              <span key={c} className="sx-chip">
                {c}
              </span>
            ))}
          </div>
        )}
      </div>
      {small ? (
        <QuickSwitches />
      ) : (
        <>
          {up && <p className="sx-up w-q">{up}</p>}
          <Pane className="sx-list">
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
                onClick={() => open(handle, entryGroup())}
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
        </>
      )}
    </div>
  );
}
