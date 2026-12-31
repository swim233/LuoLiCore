import type { ReactNode } from 'react';
import { Avatar } from '../../src/controls';
import { Stage } from '../components/Stage';

/* 「变量」页里几组需要「画成真的一小块面」的示例：字、控件的底、气泡、头像的底、字体。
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
          <div className="sc-stage-tag">{kind === 'page' ? '垫在页面底上' : '垫在卡片上'}</div>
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
        <div className="sc-face" style={{ background: 'var(--ll-l2)' }}>
          平时
        </div>
        <div className="sc-face" style={{ background: 'var(--ll-l3)' }}>
          悬停
        </div>
        <div className="sc-face" style={{ background: 'var(--ll-l3)' }}>
          选中
        </div>
        <div className="sc-face is-pill" style={{ background: 'var(--ll-l2)' }}>
          药丸
        </div>
      </div>
    </Stage>
  );
}

function Bubble({
  role,
  name,
  children,
}: {
  role: 'other' | 'self';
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
          @洛璃 帮我看看这张对焦准不准，用的是{' '}
          <code className="sc-code-in" style={{ background: 'var(--ll-bubble-code-inline)' }}>
            ISO 800
          </code>
          ：
          <pre className="sc-code-bk" style={{ background: 'var(--ll-bubble-code-block)' }}>
            {'exposure = 15s\niso = 800'}
          </pre>
        </Bubble>
        <Bubble role="self" name="自己">
          那 17 号一起去水库吗？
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
          <Avatar key={n} name={n} size={34} color={`var(--ll-who-${i})`} />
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
