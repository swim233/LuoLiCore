import { Fragment, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { IconSettings } from '../../components/icons';
import { Pane } from '@luoli/ui/scroll';
import { Badge, Button, Empty, Notice, Skeleton, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { useNarrow } from '@luoli/ui/env';
import { Star4 } from '@luoli/ui/icons';
import { useDraftCount } from '../../model/drafts';
import { useLinkPhase } from '../../model/link';
import { prompts, usePrompts } from '../../model/prompts';
import { useSettings } from '../../model/settings';
import { isValueItem } from '../../model/settings-rules';
import { getSource } from '../../model/source';
import type { ViewProps, WidgetDef } from '../types';
import { Appearance } from './Appearance';
import { EndpointSection, applyDrafts } from './Endpoint';
import { EditorBar, PromptsBody, savePrompt } from './Prompts';
import { SettingRow } from './rows';
import { GROUPS, NAV_CAPTIONS, groupOf } from './schema';
import type { GroupDef, SectionDef } from './schema';

/* 设置：「外观」是浏览器里的偏好，改了立刻生效（存 localStorage，不经核心服务）；「通用」「回复」「Telegram」是核心服务里的设置，
   改一项存一项（ADR-0016，数据层在 model/settings.ts，行和控件在 rows.tsx）。「模型」里的接口三项和「提示词」点了钮才生效（草稿，
   接口三项在 Endpoint.tsx、数据层 model/endpoint.ts，提示词在 Prompts.tsx、model/prompts.ts），分组名后面标出草稿的数目。
   「工具与服务」「运行信息」和桌面卡片还是旧样子（以后几步做）。
   全屏：左边分组，右边是无框的行；窗口里的卡片这一步不动。 */

/* 桌面卡片里还没接上的分组（骨架）：以后和全屏一起换成真的入口 */
const SKELETON_GROUPS = ['人设', '内置提示词', '白名单', '行为参数', '工具', '模型与服务', '密钥'];

/** 一节：小节名下面一道线，下面是一行行设置。核心服务没给的项（版本旧）不显示，一项都没有时整节不显示 */
function Section({ sec }: { sec: SectionDef }) {
  const s = useSettings();
  if (sec.kind === 'endpoint') return <EndpointSection sec={sec} />;
  const shown = sec.fields.filter((f) => f.locked || isValueItem(s.items[f.name]));
  if (!shown.length) return null;
  return (
    <section className="st-sec">
      <header className="st-sec-h">
        <h4>{sec.title}</h4>
        {sec.note && <span>{sec.note}</span>}
      </header>
      <div className="st-card">
        {shown.map((f) => (
          <SettingRow key={f.name} f={f} />
        ))}
      </div>
    </section>
  );
}

/** 读到了才显示内容；没读到时写加载中，或读取失败加「重试」（不影响别的部件）。连不上核心服务时由分组顶上的提示条说，这里什么都不写 */
function Loaded({
  load,
  error,
  title,
  onRetry,
  children,
}: {
  load: 'loading' | 'ready' | 'error';
  error: string;
  title: string;
  onRetry: () => void;
  children: ReactNode;
}) {
  const down = useLinkPhase() === 'down';
  if (load === 'ready') return children;
  if (down) return null;
  if (load === 'error') {
    return (
      <Empty
        title={title}
        action={
          <Button size="sm" onClick={onRetry}>
            重试
          </Button>
        }
      >
        {error && <div>{error}</div>}
      </Empty>
    );
  }
  return <Empty title="加载中…" />;
}

/** 核心服务里的设置：连不上时顶上一条提示、控件不能改；没读到时写加载中，或读取失败加「重试」（不影响别的部件） */
function ServerBody({ g }: { g: GroupDef }) {
  const s = useSettings();
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  return (
    <>
      {down && (
        <Notice tone="danger" size="lg" role="status" className="st-notice">
          与核心服务的连接中断，自动重连中。重连前无法修改。
        </Notice>
      )}
      {g.custom === 'prompts' ? (
        <Loaded
          load={p.load}
          error={p.loadError}
          title="提示词读取失败"
          onRetry={() => getSource().loadPrompts()}
        >
          <PromptsBody />
        </Loaded>
      ) : (
        <Loaded
          load={s.load}
          error={s.loadError}
          title="设置读取失败"
          onRetry={() => getSource().loadSettings()}
        >
          {g.sections.map((sec) => (
            <Section key={sec.id} sec={sec} />
          ))}
        </Loaded>
      )}
    </>
  );
}

function GroupBody({ g }: { g: GroupDef }) {
  const editing = usePrompts((x) => g.custom === 'prompts' && x.open !== null);
  return (
    <>
      {!editing && (
        <header className="st-head">
          <h3>{g.name}</h3>
          {g.blurb && <p>{g.blurb}</p>}
        </header>
      )}
      {g.scope === 'browser' ? <Appearance /> : <ServerBody g={g} />}
    </>
  );
}

/* ---------- 全屏：左边分组，右边的行 ---------- */

/** 左边的一个分组：名字后面有没生效的草稿时标出数目（接口三项、提示词的编辑） */
function NavTab({ g }: { g: GroupDef }) {
  const n = useDraftCount(g.id);
  return (
    <Tab
      value={g.id}
      className="st-tab"
      aria-label={n > 0 ? `${g.name}，${n} 项修改尚未保存` : undefined}
    >
      <span>{g.name}</span>
      {n > 0 && (
        <Badge tone="accent" title={`${n} 项修改尚未保存`}>
          {n}
        </Badge>
      )}
    </Tab>
  );
}

function SettingsFull() {
  const [cur, setCur] = useState<string>(GROUPS[0].id);
  const narrow = useNarrow();
  const g = groupOf(cur);
  // Ctrl+S：「模型」里是应用接口三项，「提示词」里是保存打开着的那一份；别的分组没有要存的，只拦住浏览器的「另存为」
  const group = useRef(g.id);
  group.current = g.id;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      if (group.current === 'model') void applyDrafts();
      else if (group.current === 'prompts') {
        const open = prompts.get().open;
        if (open) void savePrompt(open);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <Tabs
      className="set-full"
      orientation={narrow ? 'horizontal' : 'vertical'}
      value={g.id}
      onValueChange={(v) => setCur(String(v))}
    >
      <Pane className="set-nav-pane is-side">
        <TabList
          variant="side"
          className="set-nav ll-pane-sc"
          aria-label="设置分组"
          activateOnFocus
        >
          {(['browser', 'server'] as const).map((scope) => (
            <Fragment key={scope}>
              <span className="st-nav-cap">{NAV_CAPTIONS[scope]}</span>
              {GROUPS.filter((x) => x.scope === scope).map((x) => (
                <NavTab key={x.id} g={x} />
              ))}
            </Fragment>
          ))}
        </TabList>
      </Pane>
      <Pane className="set-main-pane is-main" bottom={<EditorBar active={g.id === 'prompts'} />}>
        <div className="set-main st-main ll-pane-sc" key={g.id}>
          <GroupBody g={g} />
        </div>
      </Pane>
    </Tabs>
  );
}

/* ---------- 窗口里的卡片（这一步不动：外观几项加还没接上的分组骨架） ---------- */

function SettingsCard() {
  return (
    <Pane>
      <div className="skel ll-pane-sc">
        <div className="skel-note">
          <Star4 className="st4" />
          <span>外观可以改，其余还不能在这里修改设置</span>
        </div>
        <section className="skel-live ll-inset" aria-label="外观">
          <b>外观</b>
          <Appearance compact />
        </section>
        {SKELETON_GROUPS.map((name, i) => (
          <div className="skel-group ll-inset" key={name}>
            <b>{name}</b>
            <Skeleton className="skel-bar" style={{ maxWidth: `${60 + ((i * 37) % 40)}%` }} />
          </div>
        ))}
      </div>
    </Pane>
  );
}

function SettingsView({ mode }: ViewProps) {
  return mode === 'full' ? <SettingsFull /> : <SettingsCard />;
}

export const SETTINGS_DEF: WidgetDef = {
  id: 'settings',
  name: '设置',
  icon: IconSettings,
  defaultSize: '1x1',
  thumb: () => '外观可以改，其余还不能改',
  View: SettingsView,
};
