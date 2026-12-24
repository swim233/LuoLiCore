import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { IconSettings } from '../../components/icons';
import { ReadFailed } from '../../components/ReadFailed';
import { Badge, Button, Empty, RowButton, RowList, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll } from '@luoli/ui/layout';
import { ConfirmDialog } from '@luoli/ui/overlay';
import { useStore } from '@luoli/ui/store';
import { escHooks } from '../../lib/dev-slot';
import { useDraftCount } from '../../model/drafts';
import { useLinkPhase } from '../../model/link';
import { usePrompts } from '../../model/prompts';
import { useSettings } from '../../model/settings';
import { closeDetail, settingsNav, useSel, viewGroup } from '../../model/settings-nav';
import { groupHasPick, selGone, selKey, selReady } from '../../model/settings-nav-rules';
import type { Sel } from '../../model/settings-nav-rules';
import { isValueItem, CHATS, PRIVATE_USERS } from '../../model/settings-rules';
import { getSource } from '../../model/source';
import { cancelStop, confirmStop, useToolsUi } from '../../model/tools';
import { stopText } from '../../model/tools-rules';
import { getDef, hueOf } from '../../state/desk';
import { toast } from '../../state/ui';
import type { WidgetDef } from '../types';
import { Appearance } from './Appearance';
import { ChatPicker } from './ChatPicker';
import { TgDetail } from './Detail';
import { LogDetail } from './LogDetail';
import { LogsMain } from './Logs';
import { AccountBody } from './Account';
import { applyHistoryDrafts } from './History';
import { AboutBody } from './Info';
import { PromptAbout, PromptEditor, PromptList, savePrompt } from './Prompts';
import { SecBlock } from './parts';
import { NewSourceDetail, SourceDetail, saveSource } from './SourceDetail';
import { PurposesSection, SourcesSection } from './Sources';
import { SavedToasts, SettingRow } from './rows';
import { GROUPS, HISTORY_GROUP, NAV_CAPTIONS, SINGLE_PICK, TG_PICK, groupOf } from './schema';
import type { GroupDef, SectionDef } from './schema';
import { TgRow } from './TgRow';
import { UserPicker } from './UserPicker';
import { KeptDetail, PluginDetail, PluginDialogs, savePluginCreds } from './Plugins';
import { ServiceDetail, ToolDetail, applyCreds } from './ToolDetail';
import { ToolsMiddle } from './Tools';

/* 设置：「外观」是浏览器里的偏好，改了立刻生效（存 localStorage，不经核心服务）；「通用」「回复」「Telegram」是核心服务里的设置，
   改一项存一项（ADR-0016，数据层在 model/settings.ts，行和控件在 rows.tsx）。「模型」里是模型来源和各用途的模型（Sources.tsx，
   右栏 SourceDetail.tsx，数据层 model/sources.ts）。来源的接口和「提示词」点了钮才生效（草稿，提示词在 Prompts.tsx、model/prompts.ts），分组名后面标出草稿的数目。
   「工具与服务」（ADR-0023）中栏是工具的组和服务的列表（Tools.tsx），右栏是一组工具、一个服务的详情（ToolDetail.tsx）：开关马上存，
   服务的凭据是草稿、「保存」时一起送；「运行信息」是只读的（Info.tsx）。
   「日志」的中栏是筛选和日志列表（Logs.tsx），右栏是一行的详情（LogDetail.tsx）。
   全屏是三栏（库的 Col）：左边分组，中栏是页面标题和一行行设置（库的设置行，内容列最宽 760、居中），右栏一直在：选中项的详情（Detail.tsx），
   没有选中时，有能点的行的分组写一句话，别的分组空着。普通设置行的名称不能点；能点的行（名称后面有箭头）是提示词、Telegram 的四项（白名单、唤醒词、出错提示）和「工具与服务」里的：
   点了选中这一行，提示词是主栏换成编辑器（右栏是它的说明和变量），Telegram 的几项和登录通知中栏只留一行概况、编辑控件在右栏（只选一个人的两项在弹出的小面板里）。
   选中的状态在 model/settings-nav.ts，样式在 styles/settings.css。 */

/** 一节：小节标题，下面是一行行设置。核心服务没给的项（版本旧）不显示，一项都没有时整节不显示 */
function Section({ sec }: { sec: SectionDef }) {
  const s = useSettings();
  if (sec.kind === 'sources') return <SourcesSection sec={sec} />;
  if (sec.kind === 'purposes') return <PurposesSection sec={sec} />;
  const shown = sec.fields.filter((f) => f.locked || isValueItem(s.items[f.name]));
  if (!shown.length) return null;
  return (
    <SecBlock title={sec.title} note={sec.note}>
      <div className="set-rows">
        {shown.map((f) =>
          TG_PICK.has(f.name) ? <TgRow key={f.name} f={f} /> : <SettingRow key={f.name} f={f} />,
        )}
      </div>
    </SecBlock>
  );
}

/** 读到了才显示内容；没读到时写加载中，或读取失败加「重试」（不影响别的部件）。连不上核心服务、从来没读到过时写「读取失败」加「重试」（等于顶栏的「立即重连」） */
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
  if (down) return <ReadFailed flat title={title} />;
  if (load === 'error') {
    return (
      <Empty
        flat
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
  return <Empty flat title="加载中…" />;
}

/** 核心服务里的设置和只读的两组：连不上时控件不能改（草稿留着），不写提示条（顶栏说过了）；没读到时写加载中，或读取失败加「重试」（不影响别的部件） */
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

function GroupBody({ g }: { g: GroupDef }) {
  return (
    <>
      {g.blurb && <p className="set-blurb">{g.blurb}</p>}
      {g.scope === 'browser' ? <Appearance /> : <ServerBody g={g} />}
    </>
  );
}

/* ---------- 右栏 ---------- */

function DetailView({ sel }: { sel: Sel }) {
  switch (sel.t) {
    case 'prompt':
      return <PromptAbout id={sel.id} />;
    case 'tg':
      return sel.name === PRIVATE_USERS ? (
        <UserPicker />
      ) : sel.name === CHATS ? (
        <ChatPicker />
      ) : (
        <TgDetail name={sel.name} />
      );
    case 'tool':
      return <ToolDetail id={sel.id} />;
    case 'service':
      return <ServiceDetail name={sel.name} />;
    case 'plugin':
      return <PluginDetail id={sel.id} />;
    case 'kept':
      return <KeptDetail />;
    case 'log':
      return <LogDetail at={sel.at} line={sel.line} />;
    case 'source':
      return <SourceDetail id={sel.id} />;
    case 'source-new':
      return <NewSourceDetail />;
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

/** 左边的一个分组：名字后面有没生效的草稿时标出数目（来源的接口、提示词的编辑） */
function NavItem({ g, on }: { g: GroupDef; on: boolean }) {
  const n = useDraftCount(g.id);
  return (
    <RowButton
      lines={1}
      selected={on}
      title={g.name}
      side={
        n > 0 ? (
          <Badge tone="state" title={`${n} 项修改尚未保存`}>
            {n}
          </Badge>
        ) : undefined
      }
      aria-label={n > 0 ? `${g.name}，${n} 项修改尚未保存` : undefined}
      onClick={() => viewGroup(g.id)}
    />
  );
}

/** 左栏：分组的小字（每个 56 高，第一个和别的栏的栏头同高同中线）和下面各页的一行（36 高）；选中的是强调色 15% 的实底 */
function SettingsNav({ group }: { group: string }) {
  return (
    <Col side="left" aria-label="设置分组">
      <ColScroll className="set-nav">
        {(['browser', 'server', 'info'] as const).map((scope) => (
          <div key={scope} role="group" aria-label={NAV_CAPTIONS[scope]}>
            <div className="set-navcap">
              <Title level="nav" aria-hidden="true">
                {NAV_CAPTIONS[scope]}
              </Title>
            </div>
            <RowList>
              {GROUPS.filter((x) => x.scope === scope).map((x) => (
                <NavItem key={x.id} g={x} on={x.id === group} />
              ))}
            </RowList>
          </div>
        ))}
      </ColScroll>
    </Col>
  );
}

/* 每个分组的主栏滚到哪了：从提示词的编辑器返回时，列表回到原来的位置（换到别的分组再回来也一样；只留在页面里） */
const listTops = new Map<string, number>();

/** 主栏里分组的内容：滚动区，记着、恢复滚动的位置 */
function MainList({ g }: { g: GroupDef }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (el.current) el.current.scrollTop = listTops.get(g.id) ?? 0;
  }, [g.id]);
  return (
    <ColScroll
      ref={el}
      underHead
      className="set-main"
      onScroll={(e) => listTops.set(g.id, e.currentTarget.scrollTop)}
    >
      <div className="set-col">
        <GroupBody g={g} />
      </div>
    </ColScroll>
  );
}

/** 点了开右栏的项；用小面板选的两项不开，没有别的可点的分组不写「点带箭头的项」 */
const COLUMN_PICK = new Set([...TG_PICK].filter((x) => !SINGLE_PICK.has(x)));

function SettingsFull() {
  const group = useStore(settingsNav, (s) => s.group) ?? GROUPS[0].id;
  const g = groupOf(group);
  const picked = useSel();
  const { ready, gone } = useSelState(picked);
  const sel = ready && !gone ? picked : null;
  // 提示词里选中了一份：主栏换成它的编辑器（返回就是关掉选中）
  const editing = g.custom === 'prompts' && sel?.t === 'prompt' ? sel.id : null;
  const body = useRef<HTMLDivElement>(null);
  // 选中的那一项不在了（核心服务没给这一项、提示词的 id 没了）：关右栏
  useEffect(() => {
    if (gone) closeDetail();
  }, [gone]);
  // Ctrl+S：「模型」里是保存右栏开着的那个来源的接口，「提示词」里编辑器开着一份时是保存它，「工具与服务」里右栏开着一个服务、一个插件时是保存它的凭据，开着「历史消息」一组时是应用语义检索的五项，
  // 别的什么都不存，只拦住浏览器的「另存为」
  const cur = useRef({ group: g.id, sel });
  cur.current = { group: g.id, sel };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      const { group: gid, sel: now } = cur.current;
      if (gid === 'model' && now?.t === 'source') void saveSource(now.id, { retryName: true });
      else if (gid === 'prompts' && now?.t === 'prompt') void savePrompt(now.id);
      else if (gid === 'tools' && now?.t === 'tool' && now.id === HISTORY_GROUP) {
        void applyHistoryDrafts();
      } else if (gid === 'tools' && now?.t === 'service') void applyCreds(now.name);
      else if (gid === 'tools' && now?.t === 'plugin') void savePluginCreds(now.id);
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
  // 焦点：关掉右栏以后，焦点回到打开它的那一行的名称（用鼠标、键盘留在行上的不动）；
  // 右栏直接换成另一项（点栏头的「插件 xxx」、点插件里列的工具和服务）时，被点的钮跟着旧内容卸掉了，焦点掉到 body，这时带到新右栏的关闭钮
  const right = useRef<HTMLDivElement>(null);
  const before = useRef<Sel | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = sel;
    if (!sel && was) {
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        const key = selKey(was);
        const row = [...(body.current?.querySelectorAll<HTMLElement>('[data-pick]') ?? [])].find(
          (el) => el.dataset.pick === key,
        );
        (row?.matches('button')
          ? row
          : row?.querySelector<HTMLElement>('button.ll-setname')
        )?.focus();
      });
    } else if (sel && was && selKey(sel) !== selKey(was)) {
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        right.current?.querySelector<HTMLElement>('[aria-label="关闭详情"]')?.focus();
      });
    }
  }, [sel]);
  return (
    <>
      <SettingsNav group={g.id} />
      <Col side="main" aria-label={g.name} ref={body}>
        {g.custom === 'logs' ? (
          <LogsMain />
        ) : editing ? (
          <PromptEditor id={editing} />
        ) : (
          <>
            <ColHead>
              <div className="set-col">
                <Title level="page">{g.name}</Title>
              </div>
            </ColHead>
            <MainList g={g} key={g.id} />
          </>
        )}
      </Col>
      <Col side="right" aria-label="详情" ref={right}>
        {sel ? (
          <div className="set-dswap" key={selKey(sel)}>
            <DetailView sel={sel} />
          </div>
        ) : (
          <div className="set-dnone">
            {groupHasPick(g, COLUMN_PICK) && <Empty flat title="点带箭头的项，查看其详情" />}
          </div>
        )}
      </Col>
      <StopDialog />
      <PluginDialogs />
      <SavedToasts />
    </>
  );
}

export const SETTINGS_DEF: WidgetDef = {
  id: 'settings',
  name: '设置',
  errorNote: '重新加载会保留草稿，正在输入的内容会丢失。',
  icon: IconSettings,
  lit: { hue: '#b4bfe6', x: '50%', y: '118%', period: '15s', delay: '-4s' },
  View: SettingsFull,
};
