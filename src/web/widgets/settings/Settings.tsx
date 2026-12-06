import { Fragment, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { IconSettings } from '../../components/icons';
import { Pane } from '@luoli/ui/scroll';
import { Badge, Button, Empty, Notice, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { useNarrow } from '@luoli/ui/env';
import { ConfirmDialog } from '@luoli/ui/overlay';
import { useStore } from '@luoli/ui/store';
import { escHooks } from '../../lib/dev-slot';
import { storedValue, tgSummary } from '../../model/about-rules';
import { useDraftCount } from '../../model/drafts';
import { useLinkPhase } from '../../model/link';
import { usePrompts } from '../../model/prompts';
import { useSettings } from '../../model/settings';
import { closeDetail, settingsNav, useSel, viewGroup } from '../../model/settings-nav';
import { selGone, selKey, selReady } from '../../model/settings-nav-rules';
import type { Sel } from '../../model/settings-nav-rules';
import { isValueItem } from '../../model/settings-rules';
import { getSource } from '../../model/source';
import { cancelStop, confirmStop, useToolsUi } from '../../model/tools';
import { stopText } from '../../model/tools-rules';
import { getDef, hueOf } from '../../state/desk';
import { toast } from '../../state/ui';
import type { ViewProps, WidgetDef } from '../types';
import { Appearance } from './Appearance';
import { SettingsCard, cardThumb, entryGroup } from './Card';
import { AboutDetail, TgDetail } from './Detail';
import { EndpointSection, applyDrafts } from './Endpoint';
import { AboutBody } from './Info';
import { usePick } from './pick';
import { PromptDetail, PromptList, savePrompt } from './Prompts';
import { PickRow, RowMark, SettingRow } from './rows';
import { APPEARANCE_KEYS, GROUPS, NAV_CAPTIONS, groupOf } from './schema';
import type { FieldDef, GroupDef, SectionDef } from './schema';
import { ServiceDetail, ToolDetail, applyCreds } from './ToolDetail';
import { ToolsMiddle } from './Tools';

/* 设置：「外观」是浏览器里的偏好，改了立刻生效（存 localStorage，不经核心服务）；「通用」「回复」「Telegram」是核心服务里的设置，
   改一项存一项（ADR-0016，数据层在 model/settings.ts，行和控件在 rows.tsx）。「模型」里的接口三项和「提示词」点了钮才生效（草稿，
   接口三项在 Endpoint.tsx、数据层 model/endpoint.ts，提示词在 Prompts.tsx、model/prompts.ts），分组名后面标出草稿的数目。
   「工具与服务」（ADR-0023）中栏是工具的组和服务的列表（Tools.tsx），右栏是一组工具、一个服务的详情（ToolDetail.tsx）：开关马上存，
   服务的凭据是草稿、「应用」时一起送；「运行信息」是只读的（Info.tsx）。窗口里的卡片在 Card.tsx，胶囊上的字也在那里算。
   全屏是三栏（ADR-0023）：左边分组，中栏是列表和一行行设置（无框的行），右栏是选中项的详情（Detail.tsx）。
   行的名称是个按钮，点了选中这一行：普通项的右栏是「关于此项」，提示词的右栏是编辑器，Telegram 的四项（白名单、唤醒词、出错提示）
   中栏只留一行概况、编辑控件在右栏。选中的状态在 model/settings-nav.ts，版面在 styles/settings.css 的「三栏」。 */

/** Telegram 里点开才能改的四项：中栏一行概况，编辑控件在右栏 */
const TG_PICK = new Set([
  'LUOLI_TELEGRAM_CHATS',
  'LUOLI_TELEGRAM_USERS',
  'LUOLI_WAKE_WORDS',
  'LUOLI_TELEGRAM_ERROR_TEXT',
]);

/** 概况一律写存着的值（没存进去的值不写）；这一项正在存、没存进去时名称后面标出来，原因在右栏里 */
function TgRow({ f }: { f: FieldDef }) {
  const s = useSettings();
  const pick = usePick({ t: 'tg', name: f.name });
  return (
    <PickRow
      label={f.label}
      desc={f.name === 'LUOLI_TELEGRAM_ERROR_TEXT' ? undefined : f.desc}
      summary={tgSummary(f.name, storedValue(s.items, f.name))}
      state={<RowMark name={f.name} />}
      pick={pick}
    />
  );
}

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
        {shown.map((f) =>
          TG_PICK.has(f.name) ? <TgRow key={f.name} f={f} /> : <SettingRow key={f.name} f={f} />,
        )}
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

/** 核心服务里的设置和只读的两组：连不上时顶上一条提示、控件不能改；没读到时写加载中，或读取失败加「重试」（不影响别的部件） */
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
          <PromptList items={p.items} />
        </Loaded>
      ) : g.custom === 'tools' || g.custom === 'about' ? (
        <Loaded
          load={s.load}
          error={s.loadError}
          title="设置读取失败"
          onRetry={() => getSource().loadSettings()}
        >
          {g.custom === 'tools' ? <ToolsMiddle /> : <AboutBody />}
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

/* ---------- 右栏 ---------- */

function DetailView({ sel }: { sel: Sel }) {
  switch (sel.t) {
    case 'prompt':
      return <PromptDetail id={sel.id} />;
    case 'tg':
      return <TgDetail name={sel.name} />;
    case 'about':
      return <AboutDetail name={sel.name} />;
    case 'tool':
      return <ToolDetail id={sel.id} />;
    case 'service':
      return <ServiceDetail name={sel.name} />;
  }
}

/** 选中的那一项此刻能不能在右栏里显示：数据没读到时先不显示（读到以后还在就照旧显示），读到了而它不在了要关右栏 */
function useSelState(sel: Sel | null): { ready: boolean; gone: boolean } {
  const s = useSettings();
  const p = usePrompts();
  if (!sel) return { ready: true, gone: false };
  const c = {
    settingsReady: s.load === 'ready',
    items: s.items,
    startup: s.startup,
    promptsReady: p.load === 'ready',
    promptIds: p.items.map((x) => x.id),
    toolGroups: s.toolGroups.map((x) => x.id),
    services: s.services.map((x) => x.name),
    appearanceKeys: APPEARANCE_KEYS,
  };
  return { ready: selReady(sel, c), gone: selGone(sel, c) };
}

/* ---------- 停用服务的确认框 ---------- */

/** 拨关服务的开关时，有监听任务正在使用就先弹（开关在中栏、右栏标题行，状态在 model/tools.ts）。窗体的光取设置部件此刻的颜色 */
function StopDialog() {
  const { stopping } = useToolsUi();
  const s = useSettings();
  const svc = stopping ? s.services.find((x) => x.name === stopping) : undefined;
  // 关的动画期间服务可能已经没有（核心服务不再给这一项）：文字留着上一次的
  const text = useRef(svc ? stopText(svc) : { title: '', description: '' });
  if (svc) text.current = stopText(svc);
  const def = getDef('settings');
  return (
    <ConfirmDialog
      hue={def ? hueOf(def) : undefined}
      open={!!svc}
      onOpenChange={(o) => {
        if (!o) cancelStop();
      }}
      title={text.current.title}
      description={text.current.description}
      confirmLabel="停用"
      cancelLabel="返回"
      tone="danger"
      onConfirm={() => {
        if (stopping) {
          void confirmStop(stopping).then((reason) => {
            if (typeof reason === 'string') toast(reason);
          });
        }
      }}
    />
  );
}

/* ---------- 全屏：左边分组，中栏，右栏 ---------- */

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
  const group = useStore(settingsNav, (s) => s.group) ?? GROUPS[0].id;
  const narrow = useNarrow();
  const g = groupOf(group);
  const picked = useSel();
  const { ready, gone } = useSelState(picked);
  const sel = ready && !gone ? picked : null;
  const body = useRef<HTMLDivElement>(null);
  // 选中的那一项不在了（核心服务没给这一项、提示词的 id 没了）：关右栏
  useEffect(() => {
    if (gone) closeDetail();
  }, [gone]);
  // Ctrl+S：「模型」里是应用接口三项，「提示词」里右栏开着一份时是保存它，「工具与服务」里右栏开着一个服务时是应用它的凭据，
  // 别的什么都不存，只拦住浏览器的「另存为」
  const cur = useRef({ group: g.id, sel });
  cur.current = { group: g.id, sel };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      const { group: gid, sel: now } = cur.current;
      if (gid === 'model') void applyDrafts();
      else if (gid === 'prompts' && now?.t === 'prompt') void savePrompt(now.id);
      else if (gid === 'tools' && now?.t === 'service') void applyCreds(now.name);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  // Esc：先放弃输入框里没存的改动（输入框自己处理，不会传到这里），然后关右栏，然后才是退出全屏（外壳的）
  useEffect(() => {
    const hook = (): boolean => {
      if (!settingsNav.get().sel) return false;
      // 确认框开着时让它自己先关
      if (document.querySelector('.ll-dialog[data-open]')) return true;
      closeDetail();
      return true;
    };
    escHooks.push(hook);
    return () => {
      const at = escHooks.indexOf(hook);
      if (at >= 0) escHooks.splice(at, 1);
    };
  }, []);
  // 焦点：放不下、详情换掉中栏时，打开以后焦点进详情（「返回」钮）；关掉右栏以后焦点回到打开它的那一行的名称（用鼠标、键盘留在行上的不动）
  const before = useRef<Sel | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = sel;
    if (sel && !was) {
      requestAnimationFrame(() => {
        const back = body.current?.querySelector<HTMLElement>('.st-dback');
        if (back && back.offsetParent !== null) back.focus();
      });
    } else if (!sel && was) {
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        const key = selKey(was);
        const row = [...(body.current?.querySelectorAll<HTMLElement>('[data-pick]') ?? [])].find(
          (el) => el.dataset.pick === key,
        );
        row?.focus();
      });
    }
  }, [sel]);
  return (
    <Tabs
      className="set-full"
      orientation={narrow ? 'horizontal' : 'vertical'}
      value={g.id}
      onValueChange={(v) => viewGroup(String(v))}
    >
      <Pane className="set-nav-pane is-side">
        <TabList
          variant="side"
          className="set-nav ll-pane-sc"
          aria-label="设置分组"
          activateOnFocus
        >
          {(['browser', 'server', 'info'] as const).map((scope) => (
            <Fragment key={scope}>
              <span className="st-nav-cap">{NAV_CAPTIONS[scope]}</span>
              {GROUPS.filter((x) => x.scope === scope).map((x) => (
                <NavTab key={x.id} g={x} />
              ))}
            </Fragment>
          ))}
        </TabList>
      </Pane>
      <div className="set-body" ref={body} data-open={sel ? '' : undefined}>
        <div className="set-grid">
          <Pane className="set-main-pane is-main">
            <div className="set-main st-main ll-pane-sc" key={g.id}>
              <GroupBody g={g} />
            </div>
          </Pane>
          {sel && (
            <div className="st-dwrap">
              <div className="st-dswap" key={selKey(sel)}>
                <DetailView sel={sel} />
              </div>
            </div>
          )}
        </div>
      </div>
      <StopDialog />
    </Tabs>
  );
}

function SettingsView({ mode, form, handle }: ViewProps) {
  return mode === 'full' ? <SettingsFull /> : <SettingsCard handle={handle} form={form} />;
}

export const SETTINGS_DEF: WidgetDef = {
  id: 'settings',
  name: '设置',
  icon: IconSettings,
  defaultSize: '1x1',
  lit: { hue: '#b4bfe6', x: '50%', y: '118%', period: '15s', delay: '-4s' },
  // 胶囊上的字（有草稿时草稿数，平时「模型 …」）跟着设置、提示词、草稿变
  refreshOn: ['settings:update', 'link'],
  thumb: cardThumb,
  /* 小形态点卡片进全屏：照入口的规矩先选好进哪个分组（有草稿的第一个，否则上次看的，否则「模型」） */
  beforeCardOpen: () => viewGroup(entryGroup()),
  View: SettingsView,
};
