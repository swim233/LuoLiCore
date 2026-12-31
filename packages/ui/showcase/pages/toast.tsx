import { useEffect, useRef } from 'react';
import { Button } from '../../src/controls';
import { toast } from '../../src/overlay';
import type { ToastOptions, ToasterProps } from '../../src/overlay';
import { lit } from './jsx';
import { definePage, methodsTable, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* toast 的页面定义。toast 出在页面底部（整个展示页挂着一个 <Toaster />），不在舞台里；舞台里是两个按钮，「发送」按当前各项发一条，「关闭全部」关掉。
   自动演示：指针挪到「发送」上，真的点三下：普通的、出错的、带操作的；停留按字数算（带操作的 6 秒），两条之间隔 3 到 4 秒，最多同时两条，不堆满 Toaster 的 3 条。
   点「发送」是会让页面上冒出东西的一步（popup）：用户在舞台外面的输入框里打字、舞台不在视口里（页面滚到属性表）、标签页在后台时不点。
   演示发出去的 toast 记下 id（演示点出来的点击不是可信的事件，用户自己点的是），舞台卸载（离开页面、换标签页、重播）时把没消失的关掉；用户自己发的不关。 */

const controls = [
  {
    key: 'tone',
    label: '色调',
    kind: 'seg',
    options: [
      ['default', '默认'],
      ['danger', 'danger'],
    ],
    init: 'default',
  },
  { key: 'title', label: '标题', kind: 'text', init: '' },
  { key: 'message', label: '文字', kind: 'text', init: '已恢复默认布局' },
  { key: 'action', label: '带操作', kind: 'switch', init: false },
  {
    key: 'duration',
    label: '停留时间',
    kind: 'select',
    options: [
      ['auto', '按字数'],
      ['2000', '2 秒'],
      ['10000', '10 秒'],
      ['0', '不自动消失'],
    ],
    init: 'auto',
  },
] as const satisfies readonly Control[];
type ToastValues = ValuesOf<typeof controls>;

/** 用法的几行：根上挂一次 Toaster；只有文字时 toast 一行，有选项时文字一行、选项一行一项。停留时间按字数算的不写 */
function toastUsage(v: ToastValues): string {
  const options = [
    v.tone === 'danger' ? `tone: 'danger',` : null,
    v.title ? `title: ${lit(v.title)},` : null,
    v.action ? 'action: {' : null,
    v.action ? `  label: '撤销',` : null,
    v.action ? '  onClick: undo,' : null,
    v.action ? '},' : null,
    v.duration === 'auto' ? null : `duration: ${v.duration},`,
  ].filter((line) => line !== null);
  if (options.length === 0) return ['<Toaster />', '', `toast(${lit(v.message)});`].join('\n');
  return [
    '<Toaster />',
    '',
    'toast(',
    `  ${lit(v.message)},`,
    '  {',
    ...options.map((line) => `    ${line}`),
    '  },',
    ');',
  ].join('\n');
}

export const toastPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 300,
  preset: 'tone',
  related: ['notice', 'dialog'],
  glow: (v) => (v.tone === 'danger' ? 'rgba(230, 120, 120, 0.26)' : 'rgba(83, 233, 241, 0.3)'),
  script: [
    { wait: 900, to: { sel: '[data-toast="send"]' } },
    { wait: 800, click: true, popup: true },
    { wait: 2600, set: { tone: 'danger', message: '请求失败（429），已重试 2 次' } },
    { wait: 800, click: true, popup: true },
    { wait: 3000, set: { tone: 'default', message: '已删除此会话', action: true } },
    { wait: 800, click: true, popup: true },
    { wait: 2800, to: 'away', set: { action: false, message: '已恢复默认布局' } },
  ],
  Stage: ({ v }) => {
    /* 演示点出来的 toast 的 id：舞台卸载时关掉 */
    const sent = useRef<string[]>([]);
    useEffect(
      () => () => {
        for (const id of sent.current) toast.dismiss(id);
        sent.current = [];
      },
      [],
    );
    return (
      <div className="sp-toast-stage">
        <div className="sp-toast-btns">
          <Button
            variant="primary"
            data-toast="send"
            onClick={(e) => {
              const id = toast(v.message, {
                tone: v.tone === 'danger' ? 'danger' : undefined,
                title: v.title || undefined,
                action: v.action ? { label: '撤销', onClick: () => toast('已撤销') } : undefined,
                duration: v.duration === 'auto' ? undefined : Number(v.duration),
              });
              if (!e.nativeEvent.isTrusted) sent.current.push(id);
            }}
          >
            发送
          </Button>
          <Button data-toast="dismiss" onClick={() => toast.dismiss()}>
            关闭全部
          </Button>
        </div>
        <span className="sp-toast-cap">出现在页面底部</span>
      </div>
    );
  },
  imports: () => `import { Toaster, toast } from '@luoli/ui/overlay';`,
  usage: toastUsage,
  tables: [
    named(
      'ToastOptions',
      propsTable<ToastOptions>([
        { name: 'tone', type: `'danger'` },
        { name: 'title', type: 'string' },
        { name: 'action', type: '{ label: string; onClick: () => void }' },
        { name: 'duration', type: 'number', def: '按字数' },
        { name: 'id', type: 'string' },
      ]),
    ),
    named(
      'Toaster',
      propsTable<ToasterProps>([
        { name: 'limit', type: 'number', def: '3' },
        { name: 'ref', type: 'Ref<HTMLDivElement>' },
      ]),
    ),
    named(
      'toast',
      methodsTable<typeof toast, 'toast'>([
        { name: 'toast', sig: 'toast(message, options?)', type: 'string' },
        { name: 'dismiss', sig: 'toast.dismiss(id?)', type: 'void' },
      ]),
    ),
  ],
});
