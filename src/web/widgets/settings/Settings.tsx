import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent, ReactNode } from 'react';
import { ErrorBoundary, windowText } from '../../components/ErrorBoundary';
import { ReadFailed } from '../../components/ReadFailed';
import { Button, Empty } from '@luoli/ui/controls';
import { ConfirmDialog } from '@luoli/ui/overlay';
import { useStore } from '@luoli/ui/store';
import { escHooks } from '../../lib/dev-slot';
import { useLinkPhase } from '../../model/link';
import { usePrompts } from '../../model/prompts';
import { useSettings } from '../../model/settings';
import { closeDetail, settingsNav, useSel } from '../../model/settings-nav';
import { isDeep, selGone, selReady } from '../../model/settings-nav-rules';
import type { Sel } from '../../model/settings-nav-rules';
import { isValueItem, PRIVATE_USERS } from '../../model/settings-rules';
import { getSource } from '../../model/source';
import { cancelStop, confirmStop, useToolsUi } from '../../model/tools';
import { stopText } from '../../model/tools-rules';
import { toast } from '../../state/ui';
import type { PlaceView, ViewProps, WidgetDef } from '../types';
import { AccountBody } from './Account';
import { Appearance } from './Appearance';
import { ChatPicker } from './ChatPicker';
import { passFocus, useToastFocus } from './focus';
import { SettingsHead, SettingsNav } from './Frame';
import { saveGroupCreds, savePluginCreds, saveServiceCreds } from './Creds';
import { applyHistoryDrafts } from './History';
import { AboutBody } from './Info';
import { KeptDetail, PluginDialogs } from './Kept';
import { LogsMain } from './Logs';
import { SecBlock } from './parts';
import { PluginDetail } from './Plugins';
import { PromptEditor, savePrompt } from './PromptEditor';
import { PromptList } from './PromptList';
import { SavedToasts, SettingRow } from './rows';
import { GROUPS, HISTORY_GROUP, TG_PICK, groupOf } from './schema';
import type { GroupDef, SectionDef } from './schema';
import { SourceDetail } from './SourceDetail';
import { saveSource } from './SourceEndpoint';
import { NewSourceDetail } from './SourceNew';
import { PurposesSection, SourcesSection } from './Sources';
import { Stage } from './Stage';
import { TgRow } from './TgRow';
import { ServiceDetail } from './ServiceDetail';
import { ToolDetail } from './ToolDetail';
import { ToolsMiddle } from './Tools';
import { UserPicker } from './UserPicker';

/* 设置：居中的一个窗口，大小不变。左边是分组（Frame.tsx），右边任何时候只有一层：分组的列表，或者点开的一项（怎么换页见 Stage.tsx）。
   「外观」是浏览器里的偏好，改了立刻生效（存 localStorage，不经核心服务）；「通用」「回复」「Telegram」是核心服务里的设置，
   改一项存一项（ADR-0016，数据层在 model/settings.ts，行和控件在 rows.tsx）。来源的接口、提示词、服务的凭据点「保存」才生效（草稿），
   分组名后面标出草稿的数目。「运行信息」「日志」是只读的。看哪个分组、点开了谁在 model/settings-nav.ts，样式在 styles/settings*.css */

/** 一节：标题，下面是一行行设置。核心服务没给的项（版本旧）不显示，一项都没有时整节不显示 */
function Section({ sec }: { sec: SectionDef }) {
  const s = useSettings();
  if (sec.kind === 'sources') return <SourcesSection sec={sec} />;
  if (sec.kind === 'purposes') return <PurposesSection sec={sec} />;
  const shown = sec.fields.filter((f) => f.locked || isValueItem(s.items[f.name]));
  if (!shown.length) return null;
  return (
    <SecBlock title={sec.title} note={sec.note}>
      {shown.map((f) =>
        TG_PICK.has(f.name) ? <TgRow key={f.name} f={f} /> : <SettingRow key={f.name} f={f} />,
      )}
    </SecBlock>
  );
}

/** 读到了才显示内容；没读到时写加载中，或读取失败加「重试」（不影响别的部件）。连不上核心服务、从来没读到过时写「读取失败」加「重试」（等于左上角的「立即重连」） */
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
  return (
    <div className="set-none">
      {down ? (
        <ReadFailed flat title={title} />
      ) : load === 'error' ? (
        <Empty
          flat
          title={title}
          action={
            <Button
              size="sm"
              onClick={(e) => {
                passFocus(e.currentTarget, () => null);
                onRetry();
              }}
            >
              重试
            </Button>
          }
        >
          {error && <div>{error}</div>}
        </Empty>
      ) : (
        <Empty flat title="加载中…" />
      )}
    </div>
  );
}

/** 核心服务里的设置和只读的两组：连不上时控件不能改（草稿留着），不写提示条（左上角说过了） */
function ServerBody({ g }: { g: GroupDef }) {
  const s = useSettings();
  const p = usePrompts();
  return g.custom === 'prompts' ? (
    <Loaded
      load={p.load}
      error={p.loadError}
      title="提示词读取失败"
      onRetry={() => getSource().loadPrompts()}
    >
      <PromptList items={p.items} />
    </Loaded>
  ) : (
    <Loaded
      load={s.load}
      error={s.loadError}
      title="设置读取失败"
      onRetry={() => getSource().loadSettings()}
    >
      {g.custom === 'tools' ? (
        <ToolsMiddle />
      ) : g.custom === 'about' ? (
        <AboutBody />
      ) : g.custom === 'account' ? (
        <AccountBody />
      ) : (
        g.sections.map((sec) => <Section key={sec.id} sec={sec} />)
      )}
    </Loaded>
  );
}

function GroupPage({ g }: { g: GroupDef }) {
  if (g.custom === 'logs') return <LogsMain />;
  return (
    <div className="set-in">
      {g.scope === 'browser' ? <Appearance note={g.blurb} /> : <ServerBody g={g} />}
    </div>
  );
}

function DetailPage({ sel }: { sel: Sel }) {
  switch (sel.t) {
    case 'prompt':
      return <PromptEditor id={sel.id} />;
    case 'tg':
      return sel.name === PRIVATE_USERS ? <UserPicker /> : <ChatPicker />;
    case 'tool':
      return <ToolDetail id={sel.id} />;
    case 'service':
      return <ServiceDetail name={sel.name} />;
    case 'plugin':
      return <PluginDetail id={sel.id} />;
    case 'kept':
      return <KeptDetail />;
    case 'source':
      return <SourceDetail id={sel.id} />;
    case 'source-new':
      return <NewSourceDetail />;
    case 'log':
      return null;
  }
}

/** 点开的那一项此刻能不能显示：数据没读到时先停在列表（读到以后还在就照旧进去），读到了而它不在了要退回列表 */
function useSelState(sel: Sel | null): { ready: boolean; gone: boolean } {
  const s = useSettings();
  const p = usePrompts();
  if (!sel) return { ready: true, gone: false };
  const c = {
    settingsReady: s.load === 'ready',
    items: s.items,
    promptsReady: p.load === 'ready',
    promptIds: p.items.map((x) => x.id),
    toolGroups: s.toolGroups.map((x) => x.id),
    services: s.services.map((x) => x.name),
    plugins: s.plugins.map((x) => x.id),
    keptCount: s.kept.length,
    sources: s.modelSources?.sources.map((x) => x.id) ?? [],
  };
  return { ready: selReady(sel, c), gone: selGone(sel, c) };
}

/* ---------- 停用服务的确认框 ---------- */

/** 拨关服务的开关时，有监听任务正在使用就先弹（开关在列表、详情的标题栏，状态在 model/tools.ts） */
function StopDialog() {
  const { stopping } = useToolsUi();
  const s = useSettings();
  const svc = stopping ? s.services.find((x) => x.name === stopping) : undefined;
  // 关的动画期间服务可能已经没有（核心服务不再给这一项）：文字留着上一次的
  const text = useRef(svc ? stopText(svc) : { title: '', description: '' });
  if (svc) text.current = stopText(svc);
  return (
    <ConfirmDialog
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
            if (typeof reason === 'string') toast(reason, { tone: 'danger' });
          });
        }
      }}
    />
  );
}

/* ---------- 窗口 ---------- */

/** 保存条的高（样式里的 --set-save-h）：提示条要摆在它上面 */
const SAVE_BAR = 60;

/** Ctrl+S：存开着的那一项的草稿（来源的接口、提示词、服务和插件的凭据、语义检索的五项）；别的时候什么都不存，只拦住浏览器的「另存为」 */
function useSaveKey(group: string, sel: Sel | null) {
  const cur = useRef({ group, sel });
  cur.current = { group, sel };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      const { group: gid, sel: now } = cur.current;
      if (gid === 'model' && now?.t === 'source') void saveSource(now.id, { retryName: true });
      else if (gid === 'prompts' && now?.t === 'prompt') void savePrompt(now.id);
      else if (gid === 'tools' && now?.t === 'tool') {
        void (now.id === HISTORY_GROUP ? applyHistoryDrafts() : saveGroupCreds(now.id));
      } else if (gid === 'tools' && now?.t === 'service') void saveServiceCreds(now.name);
      else if (gid === 'tools' && now?.t === 'plugin') void savePluginCreds(now.id);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

/** Esc：先放弃输入框里没存的改动（输入框自己处理，不会传到这里），然后退一层，然后才是关窗口（外壳的） */
function useBackKey() {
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
}

/** 手按下以后挪了不到这么远（像素），算没挪 */
const STEADY = 4;
/**
 * 窗口还在长大时，按下和松开之间东西从指针底下挪走了，两下落在不同的元素上，浏览器把 click 给了它们共同的上层，谁都没点到：
 * 指针自己没挪的，算点了按下时的那一个
 */
function usePressed() {
  const down = useRef<{ el: HTMLElement | null; x: number; y: number }>({ el: null, x: 0, y: 0 });
  return {
    onPointerDown: (e: PointerEvent) => {
      const el = (e.target as Element).closest<HTMLElement>('button');
      down.current = { el, x: e.clientX, y: e.clientY };
    },
    onClick: (e: MouseEvent) => {
      const { el, x, y } = down.current;
      down.current.el = null;
      if (!e.detail || !el?.isConnected || el.contains(e.target as Node)) return;
      if (Math.hypot(e.clientX - x, e.clientY - y) < STEADY) el.click();
    },
  };
}

function SettingsFull({ handle }: ViewProps) {
  const group = useStore(settingsNav, (s) => s.group) ?? GROUPS[0].id;
  const g = groupOf(group);
  const picked = useSel();
  const { ready, gone } = useSelState(picked);
  const sel = ready && !gone ? picked : null;
  useEffect(() => {
    if (gone) closeDetail();
  }, [gone]);
  useSaveKey(g.id, sel);
  useBackKey();
  useToastFocus();
  const press = usePressed();
  const main = useRef<HTMLElement>(null);
  const [head, setHead] = useState<HTMLElement | null>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const onBar = useCallback((on: boolean) => handle.setFoot(on ? SAVE_BAR : 0), [handle]);
  useEffect(() => () => handle.setFoot(0), [handle]);
  return (
    <div className="set" {...press}>
      <SettingsNav group={g.id} />
      <section className="set-main" aria-label={g.name} ref={main}>
        <SettingsHead g={g} deep={isDeep(sel)} slot={setHead} />
        <Stage
          group={g.id}
          sel={sel}
          main={main}
          head={head}
          foot={foot}
          onBar={onBar}
          label={g.name}
        >
          {(p) => (
            /* 一页出错只换掉这一页：分组栏还在，能去别的分组。外壳的那一层管的是整个窗口 */
            <ErrorBoundary
              at={p.sel ? 'settings-item' : 'settings-page'}
              kind="full"
              scope={() => document.querySelector('.set-page[data-place="on"]')}
              {...windowText(SETTINGS_DEF)}
            >
              {p.sel ? <DetailPage sel={p.sel} /> : <GroupPage g={groupOf(p.group)} />}
            </ErrorBoundary>
          )}
        </Stage>
        <div className="set-foot" ref={setFoot} />
        <div className="set-fly" aria-hidden="true" />
      </section>
      <StopDialog />
      <PluginDialogs />
      <SavedToasts />
    </div>
  );
}

const WIDTH = 1080;
const HEIGHT = 760;
/** 居中，上边至少留 64 */
const place: PlaceView = (panel) => {
  const width = Math.min(WIDTH, panel.width - 80);
  const height = Math.min(HEIGHT, panel.height - 128);
  return {
    left: (panel.width - width) / 2,
    top: Math.max(64, (panel.height - height) / 2),
    width,
    height,
  };
};

export const SETTINGS_DEF: WidgetDef = {
  id: 'settings',
  name: '设置',
  errorNote: '重新加载会保留草稿，正在输入的内容会丢失。',
  View: SettingsFull,
  place,
};
