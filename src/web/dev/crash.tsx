import { Seg } from '@luoli/ui/controls';
import { createStore, useStore } from '@luoli/ui/store';

/* 出错兜底的抛错开关和它在演示控制里的一节。开着的地方渲染时抛错 */
const PLACES: ReadonlyArray<readonly [at: string, label: string]> = [
  ['sessions-list', '会话列表'],
  ['sessions-sheet', '对话'],
  ['sessions-log', '时间线'],
  ['sessions-input', '输入区'],
  ['sessions-related', '会话资料'],
  ['stats-full', '数据统计'],
  ['panel', '最外层'],
];

const crash = createStore<{
  armed: Readonly<Record<string, boolean>>;
  mode: 'once' | 'always';
}>({ armed: {}, mode: 'once' });

export const arm = (at: string, on: boolean) =>
  crash.set((s) => ({ armed: { ...s.armed, [at]: on } }));

function Probe({ at }: { at: string }) {
  const on = useStore(crash, (s) => !!s.armed[at]);
  if (on) throw new Error(`演示控制：${at} 渲染时抛错`);
  return null;
}

/* 「一次」在兜底接住时才关掉：渲染里抛错时 React 会先同步重试一遍，那一遍还得抛 */
export const crashSwitch = {
  Probe,
  caught: (at: string) => {
    if (crash.get().mode === 'once') arm(at, false);
  },
};

export function CrashLab() {
  const { armed, mode } = useStore(crash, (s) => s);
  return (
    <section>
      <h4>出错兜底</h4>
      <div className="demo-row">
        <span>出错次数</span>
        <Seg
          id="demo-crash-mode"
          value={mode}
          items={[
            ['once', '一次', '重新加载就好'],
            ['always', '一直', '重新加载仍出错'],
          ]}
          onPick={(v) => crash.set({ mode: v as 'once' | 'always' })}
        />
      </div>
      <div className="demo-grid" style={{ marginTop: 8 }}>
        {PLACES.map(([at, label]) => (
          <button
            key={at}
            className="dbtn"
            type="button"
            data-crash={at}
            aria-pressed={!!armed[at]}
            title="让这里渲染时抛错；还没打开的窗口，打开时抛"
            onClick={() => arm(at, !armed[at])}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
