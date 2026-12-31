import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Avatar } from '../../src/controls';
import { ProfileCard } from '../../src/overlay';
import type { ProfileCardProps, ProfileRow } from '../../src/overlay';
import { stateDecl } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 资料卡的页面定义：带浮层的组件，舞台里按原大小摆，卡片画在舞台里（container）。
   触发的是头像加名字的钮，卡片盖在它上面；「展开」是受控的 open，是演示和舞台之间传的状态（hidden），开关由脚本换值。
   演示不点复制钮（会写用户的剪贴板），只把指针移上去看悬停说明。点「重试」时先转回加载、过一会儿变成已取到。
   打开会把焦点放进卡片，收起以后回到触发的钮：演示照弹出框页的规矩（popup、restore）。 */

const controls = [
  {
    key: 'kind',
    label: '种类',
    kind: 'seg',
    options: [
      ['person', '人'],
      ['group', '群'],
    ],
    init: 'person',
  },
  { key: 'username', label: '有用户名', kind: 'switch', init: true },
  {
    key: 'status',
    label: '状态',
    kind: 'seg',
    options: [
      ['ready', '已取到'],
      ['loading', '加载中'],
      ['error', '读取失败'],
      ['missing', '找不到'],
    ],
    init: 'ready',
  },
  { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
] as const satisfies readonly Control[];
export type ProfileCardValues = ValuesOf<typeof controls>;

/** 用法的几行：只写会随状态变的属性 */
function profileCardUsage(v: ProfileCardValues): string {
  return [
    ...stateDecl('open', 'false'),
    '',
    '<ProfileCard',
    '  open={open}',
    '  onOpenChange={setOpen}',
    '  trigger={<button>…</button>}',
    '  avatar={<Avatar size={64} … />}',
    v.status === 'missing'
      ? '  name="@ghost_user"'
      : `  name="${v.kind === 'group' ? '星空观测站' : '阿远'}"`,
    v.kind === 'group' && v.status !== 'missing' ? '  tag="群聊"' : null,
    v.status === 'missing' ? null : '  rows={rows}',
    v.status === 'missing' ? null : '  stats={stats}',
    v.status === 'ready' ? null : `  status="${v.status}"`,
    v.status === 'error' ? '  onRetry={reload}' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

function profileCardImports(): string {
  return [
    `import { useState } from 'react';`,
    `import { Avatar } from '@luoli/ui/controls';`,
    `import { ProfileCard } from '@luoli/ui/overlay';`,
  ].join('\n');
}

/** 舞台里的资料：几行、统计，按种类、有没有用户名排 */
export function profileOf(v: Pick<ProfileCardValues, 'kind' | 'username'>) {
  const group = v.kind === 'group';
  const rows: ProfileRow[] = [
    {
      name: 'ID',
      value: group ? '-1002345678901' : '5210819003',
      mono: true,
      copy: { text: group ? '-1002345678901' : '5210819003', label: '复制 ID' },
    },
  ];
  if (!group && v.username)
    rows.push({
      value: '@ayuan_x',
      mono: true,
      copy: { text: '@ayuan_x', label: '复制用户名' },
    });
  const stats = group
    ? ['此群中 9,092 条消息 · 37 人发言', '最早的消息 12-02 08:41']
    : ['此会话中 1,284 条消息', '首次发言 2025-11-02 20:13', '最近发言 今天 19:24'];
  return { name: group ? '星空观测站' : '阿远', tag: group ? '群聊' : undefined, rows, stats };
}

export const profileCardPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 440,
  preset: 'status',
  related: ['popover', 'avatar', 'image-viewer'],
  script: [
    { wait: 900, to: { sel: '[data-pc="trigger"]' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1800, to: { sel: '.ll-profile-copy', hover: true } },
    { wait: 1800, to: 'away' },
    { wait: 700, press: true, set: { open: false }, restore: true },
    { wait: 900, to: { sel: '[data-pc="trigger"]' }, set: { status: 'loading' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1500, set: { status: 'ready' } },
    { wait: 1800 },
    { wait: 700, set: { open: false }, restore: true },
    { wait: 900, to: 'away' },
  ],
  Stage: ({ v, set }) => {
    const [box, setBox] = useState<HTMLDivElement | null>(null);
    const p = profileOf({ kind: v.kind, username: v.username });
    const missing = v.status === 'missing';
    /* 点「重试」：先回到加载，过一会儿变成已取到 */
    const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(retry.current), []);
    return (
      <div
        className="sp-ovl"
        data-align="top"
        ref={setBox}
        style={{ '--sp-ovl-w': '520px', '--sp-ovl-h': '400px' } as CSSProperties}
      >
        <div className="sp-pc">
          <ProfileCard
            open={v.open}
            onOpenChange={(open) => set({ open })}
            trigger={
              <button type="button" className="sp-pc-trigger" data-pc="trigger">
                <Avatar size={34} name={p.name} color="var(--ll-who-1)" aria-hidden="true" />
                <span>{missing ? '@ghost_user' : p.name}</span>
              </button>
            }
            avatar={<Avatar size={64} name={p.name} color="var(--ll-who-1)" />}
            name={missing ? '@ghost_user' : p.name}
            tag={p.tag}
            rows={p.rows}
            stats={p.stats}
            status={v.status as ProfileCardProps['status']}
            onRetry={() => {
              set({ status: 'loading' });
              clearTimeout(retry.current);
              retry.current = setTimeout(() => set({ status: 'ready' }), 1200);
            }}
            container={box}
          />
        </div>
      </div>
    );
  },
  imports: profileCardImports,
  usage: profileCardUsage,
  tables: [
    named(
      'ProfileCard',
      propsTable<ProfileCardProps>([
        { name: 'open', type: 'boolean' },
        { name: 'onOpenChange', type: '(open: boolean) => void' },
        { name: 'trigger', type: 'ReactElement' },
        { name: 'avatar', type: 'ReactNode' },
        { name: 'name', type: 'string' },
        { name: 'tag', type: 'string' },
        { name: 'rows', type: 'readonly ProfileRow[]' },
        { name: 'stats', type: 'readonly ReactNode[]' },
        { name: 'status', type: `'ready' | 'loading' | 'error' | 'missing'`, def: `'ready'` },
        { name: 'onRetry', type: '() => void' },
        { name: 'label', type: 'string', def: 'name' },
        { name: 'container', type: 'HTMLElement | null', def: '<body>' },
        { name: 'within', type: 'string' },
        { name: 'labels', type: 'Partial<ProfileLabels>' },
      ]),
    ),
    named(
      'ProfileRow',
      propsTable<ProfileRow>([
        { name: 'name', type: 'string' },
        { name: 'value', type: 'string' },
        { name: 'mono', type: 'boolean', def: 'false' },
        { name: 'copy', type: '{ text: string; label: string }' },
      ]),
    ),
  ],
});
