import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Button, IconButton, Tag, Title } from '@luoli/ui/controls';
import { IconX } from '@luoli/ui/icons';
import { ColHead, ColScroll, Kv, KvItem } from '@luoli/ui/layout';
import { aboutAppearance, aboutSetting, aboutToken } from '../../model/about-rules';
import type { AboutView } from '../../model/about-rules';
import { restoreProblemText } from '../../model/changed-rules';
import type { ChangedRow } from '../../model/changed-rules';
import { useLinkPhase } from '../../model/link';
import { clearRestoreError, restoreRow, useRestoring } from '../../model/restore';
import { useSettings } from '../../model/settings';
import { closeDetail } from '../../model/settings-nav';
import { AP } from '../../model/settings-nav-rules';
import { toast } from '../../state/ui';
import { useAppearanceRows } from './Appearance';
import { SecBlock } from './parts';
import { DetailControl, DetailSpin, ErrLine } from './rows';
import { descOf, fieldOf } from './schema';

/* 右栏：选中项的详情，一直在（没有选中时写一句「点一项的名称，看它的说明和来历」，在 Settings.tsx）。栏头是名称（可带小标签）、右边是组或服务的开关、最右一个关闭钮；
   下面自己滚，最下面可以有一条操作条（服务的「放弃 · 保存」）。有两种短的详情：Telegram 四项的编辑控件，和普通项的「关于此项」（说明、名称和值、来历是「在面板中修改」时的「恢复为」）。
   选中的状态在 model/settings-nav.ts；表里写什么是纯逻辑（model/about-rules.ts）。 */

export function DetailShell({
  title,
  tag,
  extra,
  bar,
  children,
}: {
  title: ReactNode;
  /** 名称后面的小标签 */
  tag?: ReactNode;
  /** 栏头里、关闭钮前面的东西（组、服务的状态和开关） */
  extra?: ReactNode;
  /** 最下面的操作条（DetailBar） */
  bar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <ColHead>
        <Title level="col" className="set-dtitle">
          {title}
        </Title>
        {tag}
        <span className="set-dh-sp" />
        {extra}
        <IconButton edge="end" aria-label="关闭详情" title="关闭（Esc）" onClick={closeDetail}>
          <IconX />
        </IconButton>
      </ColHead>
      <ColScroll className="set-dscroll">
        <div className="set-dbody">{children}</div>
      </ColScroll>
      {bar}
    </>
  );
}

/** 底下的操作条：有内容要操作时升起；里面的内容可以限宽居中（编辑器在主栏里，最宽 960，样式由 className 写） */
export function DetailBar({
  on,
  label,
  tone,
  className,
  children,
}: {
  on: boolean;
  label: string;
  tone?: 'danger';
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`st-bar-wrap${className ? ' ' + className : ''}`}
      data-on={on ? '' : undefined}
      inert={!on}
    >
      <div className="st-bar-clip">
        <div className="st-bar" role="region" aria-label={label} data-tone={tone}>
          <div className="st-bar-in">{children}</div>
        </div>
      </div>
    </div>
  );
}

/** 小节：小节标题加下面的内容 */
export const DSection = SecBlock;

/* ---------- 关于此项的表 ---------- */

/** 名目在左、内容在右的一张表，表下面可以有一句；来历是「在面板中修改」时再下面一个「恢复为 …」钮（和「运行信息」里的恢复是同一套） */
function Facts({ view, row }: { view: AboutView; row?: ChangedRow }) {
  const down = useLinkPhase() === 'down';
  const r = useRestoring();
  const key = row?.key;
  // 红字只属于当时看着的这一项：右栏关掉、换成别的项时清掉
  useEffect(() => () => (key ? clearRestoreError(key) : undefined), [key]);
  const busy = !!key && !!r.busy[key];
  const problem = key ? r.errors[key] : undefined;
  const doRestore = async () => {
    if (!row) return;
    const out = await restoreRow(row);
    if (!out?.ok) return;
    const undo = out.undo;
    toast(
      `已恢复：${row.label}`,
      undo ? { action: { label: '撤销', onClick: () => void undo() } } : undefined,
    );
  };
  return (
    <>
      <Kv>
        {view.rows.map((x) => (
          <KvItem key={x.k} label={x.k} mono={x.mono}>
            {x.v}
          </KvItem>
        ))}
      </Kv>
      {view.foot && <p className="set-about-foot">{view.foot}</p>}
      {row && view.restoreTo !== undefined && (
        <div className="st-restore">
          {/* 字太长（白名单恢复成一长串 id）时截成一行，悬停看全 */}
          <Button
            size="sm"
            className="st-restore-btn"
            title={`恢复为 ${view.restoreTo}`}
            disabled={down || busy}
            onClick={() => void doRestore()}
          >
            <span className="st-restore-txt">恢复为 {view.restoreTo}</span>
          </Button>
          {problem && <ErrLine>{restoreProblemText(problem)}</ErrLine>}
        </div>
      )}
    </>
  );
}

/** 要恢复时的那一行（面板自己造：名称、分组名、恢复为什么；当前的值这里用不到） */
const restoreRowOf = (name: string, label: string, group: string, view: AboutView): ChangedRow => ({
  key: name,
  kind: 'setting',
  id: name,
  group,
  label,
  now: '',
  to: view.restoreTo ?? '',
  secret: view.secret,
});

/* ---------- Telegram 点开才能改的四项 ---------- */

/** 编辑控件（白名单、唤醒词、出错提示），下面是和「关于此项」一样的表和「恢复为」（不含当前的值：控件就是它） */
export function TgDetail({ name }: { name: string }) {
  const s = useSettings();
  const hit = fieldOf(name);
  const item = s.items[name];
  if (!hit || !item) return null;
  const { f, group } = hit;
  const view = aboutSetting(f, item, undefined, { value: false });
  return (
    <DetailShell title={f.label} extra={<DetailSpin name={name} bare />}>
      <DetailControl f={f} />
      <Facts view={view} row={restoreRowOf(name, f.label, group, view)} />
    </DetailShell>
  );
}

/* ---------- 关于此项 ---------- */

/** 普通项：说明、一张表、可能有「恢复为」；「外观」的项存在浏览器里，只有说明、默认值和保存位置；Bot token 标「只读」 */
export function AboutDetail({ name }: { name: string }) {
  const s = useSettings();
  const appearance = useAppearanceRows();
  if (name.startsWith(AP)) {
    const a = appearance.find((x) => AP + x.key === name);
    if (!a) return null;
    const view = aboutAppearance({ label: a.label, desc: a.hint, default: a.def });
    return (
      <DetailShell title={view.title}>
        {view.desc && <p className="set-about-desc">{view.desc}</p>}
        <Facts view={view} />
      </DetailShell>
    );
  }
  const hit = fieldOf(name);
  if (!hit) return null;
  const { f, group } = hit;
  const desc = descOf(f);
  if (f.locked) {
    const set = s.startup.some((x) => x.name === name && 'secret' in x && x.set);
    const view = aboutToken(f, set, desc);
    return (
      <DetailShell title={view.title} tag={<Tag>只读</Tag>}>
        {view.desc && <p className="set-about-desc">{view.desc}</p>}
        <Facts view={view} />
      </DetailShell>
    );
  }
  const item = s.items[name];
  if (!item) return null;
  const view = aboutSetting(f, item, desc);
  return (
    <DetailShell title={view.title}>
      {view.desc && <p className="set-about-desc">{view.desc}</p>}
      <Facts view={view} row={restoreRowOf(name, f.label, group, view)} />
    </DetailShell>
  );
}
