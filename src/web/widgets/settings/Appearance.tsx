import type { ReactNode } from 'react';
import { ConfirmButton, Field, Seg, Switch } from '@luoli/ui/controls';
import { useMotionOn } from '@luoli/ui/motion';
import { chooseMotion, usePrefs } from '../../lib/prefs';
import { AP } from '../../model/settings-nav-rules';
import { resetLayoutToDefault, setFps } from '../../state/appearance';
import { usePick } from './pick';
import { RowShell } from './rows';
import type { AppearanceKey } from './schema';

/* 「外观」的各项：存在浏览器里（lib/prefs.ts），不经核心服务，改了立刻生效（动画、帧率显示）。
   状态在 lib/prefs.ts（动画开关在 @luoli/ui/motion，由 prefs.ts 存），开发模式的演示面板也是它，所以两处同步。
   桌面卡片里（compact）标签在左、选项在右；全屏里和别的设置一样是无框的行。字照 .grill/settings/copy-final.json */

const ON_OFF: [string, string][] = [
  ['on', '开'],
  ['off', '关'],
];

/** 一行：键（右栏选中的是 ap: 加键）、名称、说明、默认值（「关于此项」里写；没有默认值的不写）、控件 */
export interface AppearanceRow {
  key: AppearanceKey;
  label: string;
  hint?: string;
  def?: string;
  ctl: ReactNode;
}

/** 「外观」的各行；右栏的「关于此项」也要它们的名称、说明、默认值 */
export function useAppearanceRows(): AppearanceRow[] {
  const p = usePrefs((x) => x);
  const motion = useMotionOn();
  return [
    {
      key: 'motion',
      def: '跟随系统',
      label: '动画',
      hint: '装饰性的动画',
      ctl: <Switch aria-label="动画" checked={motion} onChange={chooseMotion} />,
    },
    {
      key: 'fps',
      def: '关',
      label: '帧率显示',
      ctl: (
        <Seg
          label="帧率显示"
          value={p.fps ? 'on' : 'off'}
          items={ON_OFF}
          onPick={(v) => setFps(v === 'on')}
        />
      ),
    },
    {
      key: 'layout',
      label: '布局',
      hint: '部件的排列、大小与显示恢复为默认。须再点一次确认。',
      ctl: (
        <ConfirmButton onConfirm={resetLayoutToDefault} armedLabel="再点一次恢复">
          恢复默认布局
        </ConfirmButton>
      ),
    },
  ];
}

/** 全屏里的一行：名称点了在右栏看「关于此项」 */
function AppearanceItem({ r }: { r: AppearanceRow }) {
  const pick = usePick({ t: 'about', name: AP + r.key }, r.label);
  return (
    <RowShell label={r.label} desc={r.hint} pick={pick}>
      {r.ctl}
    </RowShell>
  );
}

export function Appearance({ compact }: { compact?: boolean }) {
  const rows = useAppearanceRows();
  if (compact) {
    return (
      <>
        {rows.map((r) => (
          <Field className="set-field" layout="row" key={r.key} label={r.label} hint={r.hint}>
            {r.ctl}
          </Field>
        ))}
      </>
    );
  }
  return (
    <div className="st-card">
      {rows.map((r) => (
        <AppearanceItem key={r.key} r={r} />
      ))}
    </div>
  );
}
