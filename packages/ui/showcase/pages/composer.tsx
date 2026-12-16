import { Button } from '../../src/controls';
import { Composer, MiniInput } from '../../src/forms';
import type { ComposerProps, MiniInputProps } from '../../src/forms';
import { definePage, named, propsTable, typing } from './types';
import type { Control, ValuesOf } from './types';

/* 输入区的页面定义：对话里发消息的地方。凹面加细线、圆角 16、最小高 72；多行的框跟着内容长高（最多 140，再多里面滚）；
   下面一行左边提示、右边一个主要的钮；聚焦时一圈强调色；回复中框不能打字、钮换成危险的「中止」；附件（贴进来的图）放在框和下面那一行之间。
   舞台里下面还有紧凑的一行（药丸、高 36、右边 22 高的主要钮，卡片里用）。库里只管样子和框的长高，发送、粘贴、拖入由用的地方接。
   用户在框里打字也行（写回「内容」）；自动演示一个字一个字打出一段多行的话，框跟着长高，再切到回复中、带附件 */

const controls = [
  { key: 'text', label: '内容', kind: 'multiline', init: '' },
  {
    key: 'state',
    label: '状态',
    kind: 'seg',
    options: [
      ['normal', '平常'],
      ['replying', '回复中'],
    ],
    init: 'normal',
  },
  { key: 'atts', label: '附件', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type ComposerValues = ValuesOf<typeof controls>;

const SAY =
  '下周读什么？\n轻松一点的\n一百来页\n周末能读完\n最好没读过\n周六 3 点\n老地方见\n别熬夜哦';

/** 用法的几行：回复中框不能打字、钮换成「中止」；有附件才写 attachments */
export function composerUsage(v: ComposerValues): string {
  const busy = v.state === 'replying';
  return [
    '<Composer',
    '  value={text}',
    '  onChange={onChange}',
    busy ? '  disabled' : null,
    v.atts ? '  attachments={images}' : null,
    busy ? '  hint="生成中 · Esc 中止"' : '  hint="Enter 发送"',
    busy ? '  action={stopButton}' : '  action={sendButton}',
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const composerPage = definePage({
  zoom: 1.4,
  blurb: '对话里发消息的地方，另有卡片里的紧凑一行',
  controls,
  stageHeight: 500,
  preset: 'state',
  related: ['textarea', 'button', 'input'],
  glow: () => 'rgba(83, 233, 241, 0.3)',
  script: [
    ...typing('text', SAY, 120),
    { wait: 1200, set: { text: '' } },
    { wait: 1200, set: { state: 'replying' } },
    { wait: 1600, set: { atts: true } },
    { wait: 1500, set: { state: 'normal', atts: false } },
    { wait: 800 },
  ],
  Stage: ({ v, set }) => {
    const busy = v.state === 'replying';
    return (
      <div className="sp-composer-box">
        <Composer
          aria-label="输入"
          placeholder="和洛璃说点什么…"
          value={v.text}
          onChange={(e) => set({ text: e.target.value })}
          disabled={busy}
          attachments={
            v.atts ? (
              <div className="sp-composer-atts">
                <span className="sp-att" />
                <span className="sp-att" />
              </div>
            ) : undefined
          }
          hint={busy ? '生成中 · Esc 中止' : 'Enter 发送 · Shift+Enter 换行 · 可粘贴或拖入图片'}
          action={
            busy ? <Button variant="danger">中止</Button> : <Button variant="primary">发送</Button>
          }
        />
        <MiniInput
          action={
            <Button size="sm" variant="primary">
              发送
            </Button>
          }
        >
          和洛璃说点什么…
        </MiniInput>
      </div>
    );
  },
  imports: () => `import { Composer } from '@luoli/ui/forms';`,
  usage: composerUsage,
  tables: [
    named(
      'Composer',
      propsTable<ComposerProps>(
        [
          { name: 'hint', type: 'ReactNode' },
          { name: 'action', type: 'ReactNode' },
          { name: 'attachments', type: 'ReactNode' },
          { name: 'maxHeight', type: 'number', def: '140' },
          { name: 'minHeight', type: 'number' },
          { name: 'className', type: 'string' },
          { name: 'ref', type: 'Ref<HTMLTextAreaElement>' },
        ],
        `Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows' | 'className' | 'children'>`,
      ),
    ),
    named(
      'MiniInput',
      propsTable<MiniInputProps>(
        [
          { name: 'children', type: 'ReactNode' },
          { name: 'action', type: 'ReactNode' },
        ],
        `Omit<HTMLAttributes<HTMLDivElement>, 'children'>`,
      ),
    ),
  ],
});
