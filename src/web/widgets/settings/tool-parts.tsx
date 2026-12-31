import { useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { Chevron, Code, Fold, Meter, Spinner, Switch } from '@luoli/ui/controls';
import { IconCheck } from '@luoli/ui/icons';
import { useLinkPhase } from '../../model/link';
import type { QuotaView } from '../../model/tools-rules';
import { toast } from '../../state/ui';
import { Row, SecBlock, TwoCols, useFading, useLate } from './parts';
import type { RowProps } from './parts';

/* 「工具与服务」里的零件：带灯的行、开关和它旁边的状态字、用量、说明的折叠。列表和各种详情共用 */

/* ---------- 开关和状态 ---------- */

/** 开关旁边的一句：done 到时间淡掉；wait 是正在送（没有字时只转圈） */
export type StateView = { kind: 'done' | 'wait' | 'warn' | 'dim' | 'ok'; text?: string };

/** 一直是同一个节点，只换里面的字。dot：前面带圆点（列表的行前面已经有灯，不带） */
export function SwitchState({ view, dot }: { view: StateView | null; dot?: boolean }) {
  const [shown, leaving] = useFading(view, 'done');
  return (
    <span
      className="set-swstate"
      role="status"
      data-kind={shown?.kind}
      data-dot={dot ? '' : undefined}
      data-out={leaving ? '' : undefined}
      aria-label={shown && !shown.text ? '保存中' : undefined}
    >
      {shown?.kind === 'done' && <IconCheck />}
      {shown?.kind === 'wait' && <Spinner tone="dim" />}
      {shown?.text}
    </span>
  );
}

const say = (key: string, reason: unknown) => {
  // 'confirm' 是停用的确认框开了，没有要说的
  if (typeof reason === 'string' && reason !== 'confirm')
    toast(reason, { id: 'switch:' + key, tone: 'danger' });
};

/** 拨了马上送的开关。先显示成新的值，没存进去再回来；正在送时再点没有用，样子不变。返回开关和要不要写「正在送」 */
export function useLiveSwitch({
  id,
  label,
  on,
  locked,
  busy,
  onToggle,
  ref,
}: {
  /** 同一个开关的提示条只留一条 */
  id: string;
  label: string;
  on: boolean;
  locked: boolean;
  busy: boolean;
  onToggle: (on: boolean) => Promise<unknown>;
  ref?: Ref<HTMLSpanElement>;
}): { late: boolean; ctl: ReactNode } {
  const down = useLinkPhase() === 'down';
  const late = useLate(busy);
  const [want, setWant] = useState<boolean>();
  const ctl = (
    <span className="set-sw" ref={ref}>
      <Switch
        checked={want ?? on}
        disabled={locked || down}
        aria-busy={busy || undefined}
        aria-label={label}
        onChange={(next) => {
          if (busy) return;
          setWant(next);
          void onToggle(next).then((reason) => {
            setWant(undefined);
            say(id, reason);
          });
        }}
      />
    </span>
  );
  return { late, ctl };
}

/* ---------- 行 ---------- */

export type Lamp = 'ok' | 'warn' | 'busy' | 'off';

/** 列表的一行：名称前面一盏灯，红字和说明对齐 */
export const LampRow = ({ lamp, ...rest }: RowProps & { lamp: Lamp }) => (
  <Row className="set-led" data-lamp={lamp} {...rest} />
);

/** 一行只有字：名称和右边的一个值 */
export const ValueRow = ({
  name,
  code,
  children,
}: {
  name: ReactNode;
  /** 名称是一段代码（指令） */
  code?: boolean;
  children: ReactNode;
}) => (
  <Row name={name} className={code ? 'set-cmd' : undefined}>
    <span className="set-val">{children}</span>
  </Row>
);

/** 一串代码标签：设置的键、用到的模块 */
export const Codes = ({ list }: { list: readonly string[] }) => (
  <div className="set-codes">
    {list.map((x) => (
      <Code key={x}>{x}</Code>
    ))}
  </div>
);

/** 用量：名称、已用的和上限，下面一条（超过上限时画满，数照实写） */
export const Usage = ({ q }: { q: QuotaView }) => (
  <div className="set-usage">
    <div>
      {q.title}
      <span>{usageText(q)}</span>
    </div>
    <Meter value={q.ratio} label={q.title} />
  </div>
);
export const usageText = (q: QuotaView): string =>
  `${q.used.toLocaleString('en-US')} / ${q.cap.toLocaleString('en-US')}`;

/** 收着的一段说明 */
export const Explain = ({ label, children }: { label: string; children: ReactNode }) => (
  <Fold
    className="set-explain"
    headClassName="set-explain-h"
    head={
      <>
        {label}
        <Chevron />
      </>
    }
  >
    {children}
  </Fold>
);

/* ---------- 详情 ---------- */

/** 标题栏下面的一句：没装上的原因 */
export const NoteCard = ({ tone, children }: { tone: 'warn' | 'danger'; children: ReactNode }) => (
  <div className="set-card ll-face set-notecard" data-tone={tone} role="status">
    <span>{children}</span>
  </div>
);

/** 左右两栏，只有一边有东西时占满 */
export const Parts = ({ left, right }: { left: ReactNode[]; right: ReactNode[] }) => {
  const [a, b] = [left, right].map((list) => list.filter(Boolean));
  return a.length && b.length ? (
    <TwoCols left={a} right={b} />
  ) : (
    <div className="set-colpart">{[...a, ...b]}</div>
  );
};

/** 「监听任务」「安装后才能看到…」：一张只有一句话的卡片 */
export const SayBlock = ({ title, children }: { title?: string; children: ReactNode }) => (
  <SecBlock title={title}>
    <p className="set-say">{children}</p>
  </SecBlock>
);

/** 上一次不在忙的样子：很快就好的事不写「正在…」，先留着原来的 */
export function useCalm<T>(now: T, waiting: boolean): T {
  const late = useLate(waiting);
  const calm = useRef(now);
  if (!waiting || late) calm.current = now;
  return calm.current;
}
