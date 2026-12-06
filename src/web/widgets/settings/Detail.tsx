import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Button, IconButton, Tag } from '@luoli/ui/controls';
import { IconChevronLeft, IconX } from '@luoli/ui/icons';
import { Pane } from '@luoli/ui/scroll';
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
import { DetailControl, ErrLine } from './rows';
import { descOf, fieldOf } from './schema';

/* 右栏：选中项的详情。一块安静的面（ll-inset），上面一行标题（名称、可选的小标签，最右一个关闭钮），中间自己滚动，
   底下可以有一条浮着的操作条（提示词的「放弃 · 保存」）。放不下时（样式里按容器的宽度判断）整块换掉中栏，头上是「‹ 返回」。
   这里还有两种短的详情：Telegram 四项的编辑控件，和普通项的「关于此项」（说明、一张表、来历是「在面板中修改」时的「恢复为」）。
   版面见 styles/settings.css 的「三栏」；选中的状态在 model/settings-nav.ts；表里写什么是纯逻辑（model/about-rules.ts）。 */

export function DetailShell({
  title,
  tag,
  extra,
  bar,
  fill,
  narrow,
  children,
}: {
  title: ReactNode;
  /** 名称后面的小标签 */
  tag?: ReactNode;
  /** 标题行右边、关闭钮前面的东西（组、服务的状态和开关） */
  extra?: ReactNode;
  /** 底下浮着的操作条（DetailBar） */
  bar?: ReactNode;
  /** 最后一块（提示词的编辑框）撑满剩下的高度 */
  fill?: boolean;
  /** 短内容：内容列最宽 760、靠左 */
  narrow?: boolean;
  children: ReactNode;
}) {
  return (
    <aside className="st-detail ll-inset" aria-label="详情">
      <Pane
        className="st-dpane"
        top={
          <header className="st-dh">
            <Button variant="ghost" size="sm" className="st-dback" onClick={closeDetail}>
              <IconChevronLeft /> 返回
            </Button>
            <h3 className="st-dtitle">{title}</h3>
            {tag}
            <span className="st-dh-sp" />
            {extra}
            <IconButton
              className="st-dclose"
              aria-label="关闭详情"
              title="关闭（Esc）"
              onClick={closeDetail}
            >
              <IconX />
            </IconButton>
          </header>
        }
        bottom={bar}
      >
        <div className="st-dscroll ll-pane-sc">
          <div
            className="st-dbody"
            data-fill={fill ? '' : undefined}
            data-narrow={narrow ? '' : undefined}
          >
            {children}
          </div>
        </div>
      </Pane>
    </aside>
  );
}

/** 底下的操作条：浮在窗格底部，有内容要操作时升起（样式同提示词的保存条） */
export function DetailBar({
  on,
  label,
  tone,
  children,
}: {
  on: boolean;
  label: string;
  tone?: 'danger';
  children: ReactNode;
}) {
  return (
    <div className="st-bar-wrap" data-on={on ? '' : undefined} inert={!on}>
      <div className="st-bar-clip">
        <div className="st-bar ll-glass" role="region" aria-label={label} data-tone={tone}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** 小节：小节名下面一道线 */
export function DSection({
  title,
  note,
  aside,
  children,
}: {
  title: string;
  note?: ReactNode;
  /** 小节名旁边的控件（「凭据」旁的「测试」） */
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="st-dsec">
      <header className="st-sec-h">
        <h4>{title}</h4>
        {note && <span>{note}</span>}
        {aside && <div className="st-sec-aside">{aside}</div>}
      </header>
      {children}
    </section>
  );
}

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
      <dl className="st-kv">
        {view.rows.map((x) => (
          <div className="st-kv-row" key={x.k}>
            <dt>{x.k}</dt>
            <dd>{x.mono ? <code className="st-mono">{x.v}</code> : x.v}</dd>
          </div>
        ))}
      </dl>
      {view.foot && <p className="st-desc">{view.foot}</p>}
      {row && view.restoreTo !== undefined && (
        <div className="st-restore">
          {/* 字太长（白名单恢复成一长串 id）时截成一行，悬停看全 */}
          <Button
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
    <DetailShell title={f.label} narrow>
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
      <DetailShell title={view.title} narrow>
        {view.desc && <p className="st-desc st-about-desc">{view.desc}</p>}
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
      <DetailShell title={view.title} tag={<Tag variant="soft">只读</Tag>} narrow>
        {view.desc && <p className="st-desc st-about-desc">{view.desc}</p>}
        <Facts view={view} />
      </DetailShell>
    );
  }
  const item = s.items[name];
  if (!item) return null;
  const view = aboutSetting(f, item, desc);
  return (
    <DetailShell title={view.title} narrow>
      {view.desc && <p className="st-desc st-about-desc">{view.desc}</p>}
      <Facts view={view} row={restoreRowOf(name, f.label, group, view)} />
    </DetailShell>
  );
}
