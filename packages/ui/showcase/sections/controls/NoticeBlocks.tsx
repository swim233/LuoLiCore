import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Button, Empty, Field, Notice, Skeleton, Switch } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { Group, Matrix, PanelEnv, useStageKind } from './shared';

/* 「提示条」「空状态」「骨架条」三块 */

const ARRANGE = '拖动部件换位置，点尺寸调大小，拖进收纳盒隐藏';

export function NoticeBlock() {
  const [n, setN] = useState(0);
  return (
    <Group id="ctl-notice">
      <Matrix
        name="notice"
        rows={[
          ['sm', 'sm'],
          ['lg', 'lg'],
        ]}
        cols={[
          ['text', '一句话'],
          ['danger', 'danger'],
          ['btn', '带按钮'],
          ['danger-btn', 'danger 带按钮'],
        ]}
        render={(size, col) => (
          <Notice
            size={size === 'lg' ? 'lg' : undefined}
            tone={col.startsWith('danger') ? 'danger' : undefined}
            role="status"
          >
            {col.startsWith('danger') ? '读取失败' : '加载中…'}
            {col.endsWith('btn') && <Button size={size === 'lg' ? 'md' : 'xs'}>重试</Button>}
          </Notice>
        )}
      />
      <h4 className="sc-h4">试用</h4>
      <Stage kind={useStageKind()}>
        <Notice size="lg" role="status" data-demo="notice">
          <span>
            已点击 <b data-demo-count="notice">{n}</b> 次
          </span>
          <Button onClick={() => setN(n + 1)}>点击</Button>
        </Notice>
      </Stage>
      <NoticeLeaveDemo />
    </Group>
  );
}

/* 重放整理提示条退出时那一下（面板的做法：state/actions.ts 的 setArranging 和 shell/Overlays.tsx 的 ArrangeBar）：
   点条上的「完成」→ 先量整个条的宽和位置（getBoundingClientRect）→ 写进 style.width、固定在原处（面板用 position: fixed，
   这里用 absolute：相对放这个条的外壳，展示页的缩放下也对得上）→ 去掉 is-on：透明度 0.26 秒、位移 0.34 秒的过渡淡出、上滑 14px
   （数值照面板的 .arrange-bar）→ 过了一段时间（340 + 150 + 40 毫秒）回到平常的样子，可以再点。
   库的提示条是 border-box，量到的整条宽原样写回 style.width 就对（不用再加内边距）；条本身是 inline-flex，要居中的话用的地方自己写 display: flex。
   动画关掉时照面板的 .still：只淡出 0.12 秒、不滑（样式在 showcase.css 的 .sc-leave-go）；慢放把这些时间都乘 5。 */
interface LeaveRun {
  phase: 'go' | 'back';
  /** 固定在原处的样式（phase go）；外壳的最小高，免得条脱离文档流以后下面跳一下 */
  style: CSSProperties;
  hold: number;
}
const LEAVE_KEEP_MS = 340 + 150 + 40;
const LEAVE_SLOW = 5;

function useLeaveDemo(slow: boolean) {
  const [run, setRun] = useState<LeaveRun | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((id) => window.clearTimeout(id));
  }, []);
  const play = () => {
    const el = box.current;
    const bar = el?.querySelector<HTMLElement>('.ll-notice');
    if (!bar || !el || run || !el.offsetWidth) return;
    const r = bar.getBoundingClientRect();
    const c = el.getBoundingClientRect();
    /* 展示页的缩放（CSS zoom）下，量到的是放大后的数，写回去要除掉 */
    const z = Math.round((c.width / el.offsetWidth) * 100) / 100 || 1;
    const tf = getComputedStyle(bar).transform;
    const ty = tf && tf !== 'none' ? new DOMMatrixReadOnly(tf).m42 : 0;
    setRun({
      phase: 'go',
      hold: c.height / z,
      style: {
        position: 'absolute',
        top: (r.top - ty - c.top) / z,
        left: (r.left - c.left) / z,
        width: r.width / z,
        margin: 0,
      },
    });
    timers.current.push(
      window.setTimeout(
        () => {
          /* 回到平常的样子：这一帧不要过渡 */
          setRun((s) => (s ? { ...s, phase: 'back' } : s));
          requestAnimationFrame(() => requestAnimationFrame(() => setRun(null)));
        },
        LEAVE_KEEP_MS * (slow ? LEAVE_SLOW : 1),
      ),
    );
  };
  return { run, box, play };
}

/* 「退出动画」：条先是平常的样子（整理模式里在文档流里、宽是自己的内容宽），点条上的「完成」放一遍退出 */
function NoticeLeaveDemo() {
  const kind = useStageKind();
  const [slow, setSlow] = useState(false);
  const { run, box, play } = useLeaveDemo(slow);
  const going = run?.phase === 'go';
  const barStyle: CSSProperties | undefined = run
    ? going
      ? run.style
      : { transition: 'none' }
    : undefined;
  return (
    <>
      <h4 className="sc-h4">退出动画</h4>
      <Stage kind={kind}>
        <div className="sc-pill-row sc-leave-ctl">
          <Switch
            checked={slow}
            onChange={setSlow}
            label={`慢放（${LEAVE_SLOW} 倍）`}
            data-demo="leave-slow"
          />
          <span className="sc-stage-tag">关动画时只淡出</span>
        </div>
        <PanelEnv>
          <div
            className="sc-env-leave"
            style={{ minHeight: run?.hold, ['--sc-slow' as string]: slow ? LEAVE_SLOW : 1 }}
            ref={box}
          >
            <Notice
              size="lg"
              className={`sc-m-ab sc-leave-flex ${going ? 'sc-leave-go' : ''}`}
              style={barStyle}
            >
              <span>
                <b>整理中</b>：{ARRANGE}
              </span>
              <Button pressed data-demo="leave-demo" onClick={play}>
                完成
              </Button>
            </Notice>
          </div>
        </PanelEnv>
      </Stage>
    </>
  );
}

export function EmptyBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-empty">
      <Stage kind={kind}>
        <div className="sc-pill-row">
          {(
            [
              [
                'title-text',
                '空的：现状 + 下一步',
                { title: '这个会话还没有任务。' },
                '对洛璃说「提醒我……」即可创建。',
              ],
              ['title', '仅一句话', { title: '加载中…' }, null],
              [
                'action',
                '读取失败：一句话 + 重试',
                {
                  title: '读取记忆失败，请重试。',
                  action: <Button size="sm">重试</Button>,
                },
                null,
              ],
              ['text', '没有标题', {}, '尚无会话'],
            ] as const
          ).map(([id, name, props, text]) => (
            <div key={id} className="sc-env-col" style={{ width: 220 }} data-demo={`empty-${id}`}>
              <span className="sc-stage-tag">{name}</span>
              <Empty {...props}>{text}</Empty>
            </div>
          ))}
          <div className="sc-env-stack" style={{ width: 220 }}>
            <span className="sc-stage-tag">flat</span>
            <Empty flat data-demo="empty-flat">
              今天尚无回复
            </Empty>
          </div>
        </div>
      </Stage>
    </Group>
  );
}

export function SkeletonBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-skeleton">
      <Stage kind={kind}>
        <div className="sc-env-stack" style={{ maxWidth: 360 }}>
          <Field label="线">
            <Skeleton data-demo="skel-line" />
          </Field>
          <Field label="block">
            <Skeleton shape="block" data-demo="skel-block" />
          </Field>
          <Field label="block，高 120">
            <Skeleton shape="block" style={{ height: 120 }} data-demo="skel-tall" />
          </Field>
        </div>
      </Stage>
    </Group>
  );
}
