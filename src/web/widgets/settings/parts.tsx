import type { ReactNode } from 'react';
import { Title } from '@luoli/ui/controls';
import { getDef, hueOf } from '../../state/desk';

/* 设置里几处共用的小零件：小节（标题、右边一句最淡的说明、下面是一行行设置）、确认框和对话框的光色。样式见 styles/settings.css */

/** 设置部件此刻的颜色（确认框、对话框的窗体的光取它） */
export function settingsHue(): string | undefined {
  const def = getDef('settings');
  return def ? hueOf(def) : undefined;
}

/** 小节标题：库的小节标题，后面隔 10 跟一句最淡的说明（三项一并保存，同时生效）；aside 是标题行右边的控件（「凭据」旁的「测试」） */
function SecHead({
  title,
  note,
  aside,
}: {
  title: ReactNode;
  note?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="set-sec-h">
      <Title level="sec">{title}</Title>
      {note && <span className="set-sec-note">{note}</span>}
      {aside && <div className="set-sec-aside">{aside}</div>}
    </div>
  );
}

/** 一节：小节标题加下面的内容 */
export function SecBlock({
  title,
  note,
  aside,
  children,
}: {
  title: string;
  note?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="set-sec" aria-label={title}>
      <SecHead title={title} note={note} aside={aside} />
      {children}
    </section>
  );
}
