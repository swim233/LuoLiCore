import { Fragment, useState } from 'react';
import { IconSettings } from '../../components/icons';
import { Pane } from '@luoli/ui/scroll';
import { Button, Empty, Notice, Skeleton, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { useNarrow } from '@luoli/ui/env';
import { Star4 } from '@luoli/ui/icons';
import { useLinkPhase } from '../../model/link';
import { useSettings } from '../../model/settings';
import { isValueItem } from '../../model/settings-rules';
import { getSource } from '../../model/source';
import type { ViewProps, WidgetDef } from '../types';
import { Appearance } from './Appearance';
import { SettingRow } from './rows';
import { GROUPS, NAV_CAPTIONS, groupOf } from './schema';
import type { GroupDef, SectionDef } from './schema';

/* 设置：「外观」是浏览器里的偏好，改了立刻生效（存 localStorage，不经核心服务）；「通用」「回复」「Telegram」是核心服务里的设置，
   改一项存一项（ADR-0016，数据层在 model/settings.ts，行和控件在 rows.tsx）。「模型」「提示词」「工具与服务」「运行信息」和桌面卡片还是旧样子（以后几步做）。
   全屏：左边分组，右边是无框的行；窗口里的卡片这一步不动。 */

/* 桌面卡片里还没接上的分组（骨架）：以后和全屏一起换成真的入口 */
const SKELETON_GROUPS = ['人设', '内置提示词', '白名单', '行为参数', '工具', '模型与服务', '密钥'];

/** 一节：小节名下面一道线，下面是一行行设置。核心服务没给的项（版本旧）不显示，一项都没有时整节不显示 */
function Section({ sec }: { sec: SectionDef }) {
  const s = useSettings();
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

/** 核心服务里的设置：连不上时顶上一条提示、控件不能改；没读到时写加载中，或读取失败加「重试」（不影响别的部件） */
function ServerBody({ g }: { g: GroupDef }) {
  const s = useSettings();
  const phase = useLinkPhase();
  const down = phase === 'down';
  let body;
  if (s.load === 'ready') body = g.sections.map((sec) => <Section key={sec.id} sec={sec} />);
  else if (down) body = null;
  else if (s.load === 'error')
    body = (
      <Empty
        title="设置读取失败"
        action={
          <Button size="sm" onClick={() => getSource().loadSettings()}>
            重试
          </Button>
        }
      >
        {s.loadError && <div>{s.loadError}</div>}
      </Empty>
    );
  else body = <Empty title="加载中…" />;
  return (
    <>
      {down && (
        <Notice tone="danger" size="lg" role="status" className="st-notice">
          与核心服务的连接中断，自动重连中。重连前无法修改。
        </Notice>
      )}
      {body}
    </>
  );
}

function GroupBody({ g }: { g: GroupDef }) {
  return (
    <>
      <header className="st-head">
        <h3>{g.name}</h3>
        {g.blurb && <p>{g.blurb}</p>}
      </header>
      {g.scope === 'browser' ? <Appearance /> : <ServerBody g={g} />}
    </>
  );
}

/* ---------- 全屏：左边分组，右边的行 ---------- */

function SettingsFull() {
  const [cur, setCur] = useState<string>(GROUPS[0].id);
  const narrow = useNarrow();
  const g = groupOf(cur);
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
                <Tab key={x.id} value={x.id}>
                  {x.name}
                </Tab>
              ))}
            </Fragment>
          ))}
        </TabList>
      </Pane>
      <Pane className="set-main-pane is-main">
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
