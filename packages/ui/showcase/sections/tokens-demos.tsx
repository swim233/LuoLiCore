import { useState } from 'react';
import type { ReactNode } from 'react';
import { ACCENT_SCOPE, AccentProvider, accentStyle } from '../../src/accent';
import type { Accent } from '../../src/accent';
import { Button, Dot, Link, RowButton, Seg, Spinner, Switch, Tag } from '../../src/controls';
import { Checkbox, Input, Select, Slider } from '../../src/forms';
import { Menu, MenuButton, MenuContent, MenuItem } from '../../src/overlay';
import { Stage } from '../components/Stage';
import { PART_HUES } from '../data/part-hues';
import { CodeLines } from '../shell/CodeBlock';

/* 「变量」页里几组需要「画成真的一小块面」的示例：文字四档、控件的底、嵌进去的面、玻璃、窗口、气泡、每人一色、字体。
   全部引用库的变量，不另写一套数字；只是示意变量，不是控件、气泡组件 */

const TEXT_LINES: [string, string, string][] = [
  ['--ll-fg', 'var(--ll-fg)', '主要文字：星空观测站，今晚 22:30 集合 Stargazing 0123'],
  ['--ll-fg-2', 'var(--ll-fg-2)', '次要文字：英仙座流星雨极大期在 8 月 12 日前后'],
  ['--ll-fg-3', 'var(--ll-fg-3)', '三级文字：没选中的标签、辅助的说明 Perseids 12–13 Aug'],
  ['--ll-fg-dim', 'var(--ll-fg-dim)', '最淡的字：时间 11:46、条数 10 条消息、id -1001288362002'],
];
export function TextDemo() {
  return (
    <div className="sc-demo-2">
      {(['page', 'lit'] as const).map((kind) => (
        <Stage key={kind} kind={kind}>
          <div className="sc-stage-tag">{kind === 'page' ? '垫在页面底上' : '垫在光面上'}</div>
          {TEXT_LINES.map(([name, color, text]) => (
            <p key={name} className="sc-textline" style={{ color }}>
              <code>{name}</code>
              {text}
            </p>
          ))}
        </Stage>
      ))}
    </div>
  );
}

export function CtlDemo() {
  return (
    <Stage kind="lit">
      <div className="sc-faces">
        <div className="sc-face" style={{ background: 'var(--ll-ctl-bg)' }}>
          平时
        </div>
        <div className="sc-face" style={{ background: 'var(--ll-ctl-bg-hover)' }}>
          悬停
        </div>
        <div className="sc-face" style={{ background: 'var(--ll-ctl-bg-on)' }}>
          选中
        </div>
        <div className="sc-face is-pill" style={{ background: 'var(--ll-ctl-bg)' }}>
          药丸
        </div>
      </div>
    </Stage>
  );
}

export function InsetDemo() {
  return (
    <Stage kind="lit">
      <div className="sc-inset">
        <div className="sc-inset-title">设置的分组</div>
        <div className="sc-inset-row">
          <span>动画</span>
          <span className="sc-inset-input">跟随系统</span>
        </div>
        <div className="sc-inset-row">
          <span>折叠的内容</span>
          <span className="sc-inset-fold">思考了 4 秒 ›</span>
        </div>
      </div>
    </Stage>
  );
}

export function GlassDemo() {
  return (
    <div className="sc-glass-stage">
      <i className="sc-blob" style={{ left: '4%', top: '30px', background: 'var(--ll-accent)' }} />
      <i className="sc-blob" style={{ left: '34%', top: '48px', background: 'var(--ll-star)' }} />
      <i
        className="sc-blob"
        style={{ left: '62%', top: '24px', background: 'var(--ll-warning)' }}
      />
      <i
        className="sc-blob"
        style={{ left: '84%', top: '60px', background: 'var(--ll-ok)', width: 90 }}
      />
      <div className="sc-glass">
        <div className="sc-glass-item is-on">星空观测站</div>
        <div className="sc-glass-item">周末打球</div>
        <div className="sc-glass-item">读书会</div>
      </div>
      <div className="sc-glass is-toast">已复制</div>
    </div>
  );
}

export function WindowDemo() {
  return (
    <div className="sc-win-demo">
      <div className="sc-win">
        <div className="sc-win-side">全屏会话左边的列表（--ll-side-bg）</div>
        <div className="sc-win-main">
          <div className="sc-win-title">窗口</div>
          <div className="sc-dim">
            窗口的底（--ll-lit-base）和外阴影，窗格的上下渐变取窗口的底色。
          </div>
        </div>
        <div className="sc-win-tint">窗格渐变的底（--ll-pane-tint）</div>
      </div>
    </div>
  );
}

function Bubble({
  role,
  name,
  children,
}: {
  role: 'other' | 'self' | 'assistant';
  name: string;
  children: ReactNode;
}) {
  return (
    <div className={`sc-msg is-${role}`}>
      <div className="sc-msg-name">{name}</div>
      <div
        className="sc-bubble"
        style={{ background: `var(--ll-bubble-${role}-bg)`, color: `var(--ll-bubble-${role}-fg)` }}
      >
        {children}
      </div>
    </div>
  );
}

export function BubbleDemo() {
  return (
    <Stage kind="lit">
      <div className="sc-chat">
        <Bubble role="other" name="月亮不睡">
          @洛璃 帮我看看这张对焦准不准
        </Bubble>
        <Bubble role="self" name="自己">
          那 17 号一起去水库吗？
        </Bubble>
        <Bubble role="assistant" name="洛璃">
          对焦挺准的！环形山的边缘很锐利，后期拉一下就好～ 试试{' '}
          <code className="sc-code-in" style={{ background: 'var(--ll-bubble-code-inline)' }}>
            ISO 800
          </code>
          ：
          <pre className="sc-code-bk" style={{ background: 'var(--ll-bubble-code-block)' }}>
            {'exposure = 15s\niso = 800'}
          </pre>
        </Bubble>
      </div>
    </Stage>
  );
}

const WHO = [
  '小明',
  '小雨',
  '月亮不睡',
  '观星人老周',
  '胖虎',
  '阿尔吉侬',
  'Lyra',
  'Orion',
  '书虫',
  '洛璃之友',
];
export function WhoDemo() {
  return (
    <Stage kind="page">
      <div className="sc-who">
        {WHO.map((n, i) => (
          <span key={n} style={{ color: `var(--ll-who-${i})` }}>
            {n}
          </span>
        ))}
      </div>
    </Stage>
  );
}

export function FontDemo() {
  return (
    <div className="sc-demo-2">
      <Stage kind="page">
        <div className="sc-stage-tag">--ll-font-ui</div>
        <div className="sc-fontdemo" style={{ fontFamily: 'var(--ll-font-ui)' }}>
          <p>中文：星空观测站，今晚的英仙座流星雨很不错。</p>
          <p>English: The Perseids peak on the night of 12–13 August.</p>
          <p>数字：0123456789 · 12:30 · 3.14159 · 1,024 tokens</p>
        </div>
      </Stage>
      <Stage kind="page">
        <div className="sc-stage-tag">--ll-font-mono</div>
        <div className="sc-fontdemo" style={{ fontFamily: 'var(--ll-font-mono)' }}>
          <p>中文：星空观测站，今晚的英仙座流星雨很不错。</p>
          <p>English: const stars = await fetch(&apos;/sky&apos;);</p>
          <p>数字：0123456789 · 12:30 · 3.14159 · 1,024 tokens</p>
        </div>
      </Stage>
      <Stage kind="page">
        <div className="sc-stage-tag">--ll-font-mono-ui</div>
        <div className="sc-fontdemo" style={{ fontFamily: 'var(--ll-font-mono-ui)' }}>
          <p>中文：星空观测站，今晚的英仙座流星雨很不错。</p>
          <p>English: const stars = await fetch(&apos;/sky&apos;);</p>
          <p>数字：0123456789 · 12:30 · 3.14159 · 1,024 tokens</p>
        </div>
      </Stage>
    </div>
  );
}

/* 换强调色：一个窗口（这里是舞台里的一块）换了强调色和状态色，里面的控件、选中的底、链接、聚焦的框都跟着变，
   挂在页面最外层的浮层（选择框的下拉、菜单）也用打开它的这一块的颜色。做法见 tokens.css 的「换强调色」和 @luoli/ui/accent。
   下面的说明和代码是用法：什么时候用强调色、什么时候用状态色，怎么换，浮层为什么要另外包一层 */
const ACCENTS = {
  cyan: { accent: '#53e9f1', label: '青（全局的）' },
  blue: { accent: PART_HUES.sessions, state: '#31cbee', label: '蓝' },
  pink: { accent: PART_HUES.tasks, state: '#d69afd', label: '粉' },
  lavender: { accent: PART_HUES.settings, state: '#7ac4f3', label: '灰蓝' },
} as const satisfies Record<string, Accent & { label: string }>;
type AccentKey = keyof typeof ACCENTS;
const PEOPLE = [
  { value: 'book', label: '读书会' },
  { value: 'star', label: '星空观测站' },
  { value: 'ball', label: '周末打球' },
];

/** 说明：什么时候用强调色、什么时候用状态色；怎么换，浮层为什么要另外包一层 */
const ACCENT_NOTES = [
  '强调色用在「点中的、能操作的」：选中的底、按钮、开关、链接、聚焦的框。状态色用在「现在是什么情况」：Tag、Badge、Dot、Spinner 的 tone="state"（条件成立、未保存、正在请求、等待合并）。窗口的强调色已经用在每个控件上，状态得另有一种颜色才看得出来；不给状态色时同强调色。压在强调色上的字不换，所以强调色须是浅色。',
  '在窗口最外层的元素上写 accentStyle(…) 的变量、加类 ll-accent-scope，里面的东西全跟着变（由强调色算出来的变量在这一层重新算）。选择框的下拉、菜单这样的浮层画在页面最外层，继承不到这一层的变量：用 AccentProvider 包住窗口，浮层从上下文取打开它的地方的颜色（嵌套的浮层同样）。提示气泡、提示条不属于哪个窗口，不跟。',
] as const;

/** 用法的几行：当前挑的这一组颜色 */
function accentCode(a: Accent): string {
  const win = a.state
    ? `{ accent: '${a.accent}', state: '${a.state}' }`
    : `{ accent: '${a.accent}' }`;
  return [
    `import { ACCENT_SCOPE, AccentProvider, accentStyle } from '@luoli/ui/accent';`,
    '',
    `const win = ${win};`,
    '',
    '<AccentProvider value={win}>',
    '  <div className={ACCENT_SCOPE} style={accentStyle(win)}>',
    '    …',
    '  </div>',
    '</AccentProvider>',
  ].join('\n');
}

export function AccentDemo() {
  const [which, setWhich] = useState<AccentKey>('pink');
  const [on, setOn] = useState(true);
  const [checked, setChecked] = useState(true);
  const [vol, setVol] = useState(60);
  const [who, setWho] = useState<string | null>('star');
  const a: Accent = ACCENTS[which];
  return (
    <div className="sc-accent-demo">
      <div className="sc-accent-pick">
        <Seg
          label="强调色"
          value={which}
          items={(Object.keys(ACCENTS) as AccentKey[]).map((k) => [k, ACCENTS[k].label] as const)}
          onPick={setWhich}
        />
      </div>
      <Stage kind="lit">
        <AccentProvider value={a}>
          <div className={`sc-accent-box ${ACCENT_SCOPE}`} style={accentStyle(a)}>
            <div className="sc-accent-row">
              <Button variant="primary">主要按钮</Button>
              <Button>次要按钮</Button>
              <Switch checked={on} onChange={setOn} aria-label="开关" />
              <Checkbox checked={checked} onCheckedChange={setChecked}>
                勾选
              </Checkbox>
              <Link href="#accent" onClick={(e) => e.preventDefault()}>
                链接
              </Link>
            </div>
            <div className="sc-accent-row">
              <Slider aria-label="音量" value={vol} onValueChange={setVol} />
              <Input aria-label="输入框" placeholder="点进来看聚焦的框" />
              <Select
                className="sc-accent-select"
                aria-label="会话"
                options={PEOPLE}
                value={who}
                onValueChange={setWho}
                placeholder="选一个会话"
              />
              <Menu>
                <MenuButton>菜单</MenuButton>
                <MenuContent>
                  <MenuItem>新建对话</MenuItem>
                  <MenuItem>搜索</MenuItem>
                </MenuContent>
              </Menu>
            </div>
            <div className="sc-accent-row">
              <RowButton title="选中的一行" selected lines={1} />
              <Tag tone="accent">强调色的标签</Tag>
              <Tag tone="state">状态色的标签</Tag>
              <span className="sc-accent-state">
                <Dot tone="state" /> 等待合并
              </span>
              <span className="sc-accent-state">
                <Spinner tone="state" /> 正在请求
              </span>
            </div>
          </div>
        </AccentProvider>
      </Stage>
      <div className="sc-note">
        {ACCENT_NOTES[0]}
        <br />
        {ACCENT_NOTES[1]}
      </div>
      <CodeLines code={accentCode(a)} />
    </div>
  );
}
