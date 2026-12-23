import { useRef } from 'react';
import type { ComponentProps } from 'react';
import { Button } from '../../src/controls';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '../../src/overlay';
import type { ConfirmDialogProps, DialogContentProps } from '../../src/overlay';
import { DIALOG_HUES, dialogHueOf } from '../lib/dialog-hues';
import { OvlBox } from './overlay-common';
import { jsx, jsxOpen, strAttr } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 对话框和确认框的页面定义。对话框是模态的（锁页面滚动、外面不接指针、焦点锁在里面），演示不能把整个页面占住，所以舞台里的这一个：
   - 留在舞台里：DialogContent 的 container 指到舞台里的一块，库里铺满视口的遮罩和定位容器在 page.css 里改成铺满这一块；
   - 不是模态的：Dialog 的 modal={false}（页面能滚、外面照常接鼠标，不加遮罩的拦截层、不锁滚动、不把外面标成不可用）；
   - 演示打开时不抢焦点：initialFocus、finalFocus 在演示开的那一次返回 false（焦点不进对话框、关了也不动）；用户自己点「打开」时照库的默认（焦点进对话框、关了回到钮）；
   - 点外面：对话框点外面就关（和真的对话框点遮罩一样）；确认框点外面不关（disablePointerDismissal），按 Esc、点按钮关。
   确认框（ConfirmDialog）库里是 Base UI 的 AlertDialog，它一定是模态的、没有 modal 这一项，放不进舞台：舞台里的确认框用 Dialog 加同样的零件
   （DialogContent size="sm"、标题、说明、取消和确认两个按钮）拼出来，样子一样，role 是 dialog 不是 alertdialog。用法代码里写的是真的 ConfirmDialog。
   真的模态的样子在「全部状态」里。 */

const controls = [
  {
    key: 'kind',
    label: '种类',
    kind: 'seg',
    options: [
      ['dialog', '对话框'],
      ['confirm', '确认框'],
    ],
    init: 'dialog',
  },
  {
    key: 'size',
    label: '尺寸',
    kind: 'seg',
    options: [
      ['sm', 'sm'],
      ['md', 'md'],
      ['lg', 'lg'],
    ],
    init: 'md',
  },
  { key: 'closable', label: '关闭按钮', kind: 'switch', init: true },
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
  {
    key: 'hue',
    label: '光的颜色',
    kind: 'select',
    options: DIALOG_HUES.map((h) => [h.key, h.label] as const),
    init: 'default',
  },
  { key: 'title', label: '标题', kind: 'text', init: '会话设置' },
  { key: 'description', label: '说明', kind: 'text', init: '仅对此会话生效。' },
  { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
] as const satisfies readonly Control[];
type DialogValues = ValuesOf<typeof controls>;

/** 用法的几行：对话框写 Dialog 加触发按钮；确认框写 ConfirmDialog（尺寸固定 sm，没有关闭按钮）。和默认值一样的属性不写（光的颜色选「默认」时不写 hue） */
function dialogUsage(v: DialogValues): string {
  const hue = dialogHueOf(v.hue);
  if (v.kind === 'confirm')
    return [
      '<ConfirmDialog',
      '  trigger={<Button>打开</Button>}',
      v.tone === 'danger' ? '  tone="danger"' : null,
      hue ? `  ${strAttr('hue', hue)}` : null,
      `  ${strAttr('title', v.title)}`,
      v.description ? `  ${strAttr('description', v.description)}` : null,
      '  onConfirm={clearConversation}',
      '/>',
    ]
      .filter((line) => line !== null)
      .join('\n');
  return [
    '<Dialog>',
    '  <DialogTrigger',
    '    render={<Button />}',
    '  >',
    '    打开',
    '  </DialogTrigger>',
    ...jsxOpen(
      'DialogContent',
      [
        v.size === 'md' ? null : `size="${v.size}"`,
        hue ? strAttr('hue', hue) : null,
        v.closable ? 'closable' : null,
      ].filter((a) => a !== null),
      2,
    ),
    jsx('DialogTitle', [], v.title, 4),
    v.description ? jsx('DialogDescription', [], v.description, 4) : null,
    '    <DialogFooter>',
    '      <DialogClose',
    '        render={<Button />}',
    '      >',
    '        关闭',
    '      </DialogClose>',
    '    </DialogFooter>',
    '  </DialogContent>',
    '</Dialog>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

/** 引入的几行：确认框只要 Button 和 ConfirmDialog；对话框按用法里用到的写，说明空着时用法里没有 DialogDescription，引入里也不放 */
function dialogImports(v: DialogValues): string {
  if (v.kind === 'confirm')
    return [
      `import { Button } from '@luoli/ui/controls';`,
      `import { ConfirmDialog } from '@luoli/ui/overlay';`,
    ].join('\n');
  return [
    `import { Button } from '@luoli/ui/controls';`,
    'import {',
    '  Dialog,',
    '  DialogClose,',
    '  DialogContent,',
    v.description ? '  DialogDescription,' : null,
    '  DialogFooter,',
    '  DialogTitle,',
    '  DialogTrigger,',
    `} from '@luoli/ui/overlay';`,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const dialogPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 420,
  preset: 'kind',
  related: ['popover', 'toast', 'confirm'],
  glow: (v) => (v.tone === 'danger' ? 'rgba(230, 120, 120, 0.26)' : 'rgba(83, 233, 241, 0.3)'),
  script: [
    { wait: 900, to: { sel: '[data-dlg="open"]' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2400, to: { sel: '[data-dlg="close"]' } },
    { wait: 900, press: true, set: { open: false } },
    {
      wait: 1200,
      to: { sel: '[data-dlg="open"]' },
      set: {
        kind: 'confirm',
        tone: 'danger',
        title: '清空此会话？',
        description: '清空后无法恢复。',
      },
    },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2400, to: { sel: '[data-dlg="confirm"]' } },
    { wait: 900, press: true, set: { open: false } },
    {
      wait: 1500,
      to: 'away',
      set: {
        kind: 'dialog',
        tone: 'default',
        title: '会话设置',
        description: '仅对此会话生效。',
      },
    },
  ],
  Stage: ({ v, set }) => {
    /* 演示开的那一次不动焦点；用户自己点「打开」的那一次照库的默认。点触发的钮才是用户开的：演示开是改 open 这个值，不经过钮 */
    const byUser = useRef(false);
    const confirm = v.kind === 'confirm';
    const size = confirm ? 'sm' : (v.size as DialogContentProps['size']);
    return (
      <OvlBox dialog>
        {(box) => (
          <Dialog
            modal={false}
            disablePointerDismissal={confirm}
            open={v.open}
            onOpenChange={(open, details) => {
              /* 预设、「演示中」标记和「重播」画在遮罩上面，点它们、Tab 到它们都不算点外面或走开：对话框不因此关 */
              if (!open && (details.reason === 'outside-press' || details.reason === 'focus-out')) {
                const to =
                  details.event instanceof FocusEvent
                    ? details.event.relatedTarget
                    : details.event.target;
                if (to instanceof Element && to.closest('.sp-presets, .sp-stage-tools')) {
                  details.cancel();
                  return;
                }
              }
              if (open) byUser.current = details.reason === 'trigger-press';
              set({ open });
            }}
          >
            <DialogTrigger render={<Button data-dlg="open" />}>打开</DialogTrigger>
            <DialogContent
              size={size}
              hue={dialogHueOf(v.hue)}
              closable={!confirm && v.closable}
              container={box}
              initialFocus={() => byUser.current}
              finalFocus={() => byUser.current}
            >
              <DialogTitle>{v.title}</DialogTitle>
              {v.description && <DialogDescription>{v.description}</DialogDescription>}
              <DialogFooter>
                {confirm ? (
                  <>
                    <DialogClose render={<Button data-dlg="cancel" />}>取消</DialogClose>
                    <DialogClose
                      render={
                        <Button
                          data-dlg="confirm"
                          variant={v.tone === 'danger' ? 'danger' : 'primary'}
                        />
                      }
                    >
                      确定
                    </DialogClose>
                  </>
                ) : (
                  <DialogClose render={<Button data-dlg="close" />}>关闭</DialogClose>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </OvlBox>
    );
  },
  imports: dialogImports,
  usage: dialogUsage,
  tables: [
    named(
      'Dialog',
      propsTable<ComponentProps<typeof Dialog>>(
        [
          { name: 'open', type: 'boolean' },
          { name: 'defaultOpen', type: 'boolean', def: 'false' },
          { name: 'onOpenChange', type: '(open, details) => void' },
          { name: 'modal', type: `boolean | 'trap-focus'`, def: 'true' },
          { name: 'disablePointerDismissal', type: 'boolean', def: 'false' },
          { name: 'handle', type: 'DialogHandle' },
        ],
        'Dialog.Root.Props',
      ),
    ),
    named(
      'DialogContent',
      propsTable<DialogContentProps>(
        [
          { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'md'` },
          { name: 'closable', type: 'boolean', def: 'false' },
          { name: 'hue', type: 'string', def: 'var(--ll-dialog-hue)' },
          {
            name: 'container',
            type: 'HTMLElement | null | RefObject<HTMLElement | null>',
            def: '<body>',
          },
          { name: 'initialFocus', type: 'boolean | RefObject | (type) => …' },
          { name: 'finalFocus', type: 'boolean | RefObject | (type) => …' },
          { name: 'className', type: 'string' },
        ],
        `Omit<Dialog.Popup.Props, 'className'>`,
      ),
    ),
    named(
      'ConfirmDialog',
      propsTable<ConfirmDialogProps>([
        { name: 'title', type: 'ReactNode' },
        { name: 'description', type: 'ReactNode' },
        { name: 'confirmLabel', type: 'ReactNode', def: `'确定'` },
        { name: 'cancelLabel', type: 'ReactNode', def: `'取消'` },
        { name: 'tone', type: `'danger'` },
        { name: 'focusCancel', type: 'boolean', def: `tone 为 'danger' 时 true` },
        { name: 'onConfirm', type: '() => void' },
        { name: 'trigger', type: 'ReactElement' },
        { name: 'open', type: 'boolean' },
        { name: 'defaultOpen', type: 'boolean' },
        { name: 'onOpenChange', type: '(open, details) => void' },
        {
          name: 'container',
          type: 'HTMLElement | null',
          def: '<body>',
        },
        { name: 'hue', type: 'string', def: 'var(--ll-dialog-hue)' },
        { name: 'children', type: 'ReactNode' },
      ]),
    ),
  ],
});
