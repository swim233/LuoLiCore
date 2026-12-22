import type { ReactNode } from 'react';
import { IconButton, Title } from '@luoli/ui/controls';
import { IconX } from '@luoli/ui/icons';
import { ColHead, ColScroll } from '@luoli/ui/layout';
import { useSettings } from '../../model/settings';
import { closeDetail } from '../../model/settings-nav';
import { isValueItem } from '../../model/settings-rules';
import { SecBlock } from './parts';
import { DetailControl, DetailSpin } from './rows';
import { fieldOf } from './schema';

/* 右栏：选中项的详情，一直在（没有选中时有的分组写一句提示，在 Settings.tsx）。栏头是名称（可带小标签）、右边是组或服务的开关、最右一个关闭钮；
   下面自己滚，最下面可以有一条操作条（服务的「放弃 · 保存」）。这个文件里有 Telegram 四项的详情：编辑控件。
   选中的状态在 model/settings-nav.ts。 */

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

/* ---------- Telegram 点开才能改的四项 ---------- */

/** 编辑控件（白名单、唤醒词、出错提示） */
export function TgDetail({ name }: { name: string }) {
  const s = useSettings();
  const hit = fieldOf(name);
  const item = s.items[name];
  if (!hit || !isValueItem(item)) return null;
  const { f } = hit;
  return (
    <DetailShell title={f.label} extra={<DetailSpin name={name} bare />}>
      <DetailControl f={f} />
    </DetailShell>
  );
}
