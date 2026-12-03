import { useEffect, useRef, useState } from 'react';
import { ChatBubble, ChatMentions } from '../../src/chat';
import type { ChatSide } from '../../src/chat';
import { Seg, Switch } from '../../src/controls';
import { Slider } from '../../src/forms';
import { fx } from '../../src/fx';
import { useMotionOn } from '../../src/motion';
import { centerInViewport, heroCode, revealStep } from '../lib/home';
import { LitWin } from '../components/LitWin';
import { CodeLines } from '../shell/CodeBlock';
import { ASKS, REPLIES } from './data';

/* 首页的活的演示：光面的底，三样东西浮在上面：
   - 对话：小明的一句问话和洛璃逐字输出的回复（两个真的气泡）。三组问答循环：每 TICK_MS 毫秒到一截字，
     到齐以后光标停一会儿、从光标那里迸一次星尘，再过一会儿换下一组；
   - 代码卡片：这个气泡的用法代码，跟着下面两项变；
   - 调节卡片：毛玻璃（开关）、气泡位置（分段）、输出速度（滑块），真的管着上面的气泡。
     「毛玻璃」那一行是 <label>（点标题等于点开关）；分段选择、滑块自己带名称（aria-label），它们的行不用 <label>：
     <label> 会把里面第一个能标注的东西（分段里的「左」钮）的名称变成标题，点标题还会点到那个钮上
   循环一直播，鼠标移进去不停（调节卡片就是让人边播边调的）；不碰键盘焦点。
   动画关着时不循环：直接显示第一组问答、回复是完整的，光不挪（库的 still.css）、卡片不浮、不迸星尘（后两样在样式里只给 .motion 下的写），
   调节照样能用；动画重新打开从第一组重新播。离开首页时这个组件卸载，定时器随之全部停掉 */
const TICK_MS = 190;
/** 光标在最后一个字后面停多久（毫秒），再淡出 */
const LINGER_MS = 1800;
/** 一组播完以后停多久（毫秒）再换下一组 */
const HOLD_MS = 4600;
const TIME = '21:38';
/** 底的光的颜色：对话部件的（面板里对话的光面也是这个紫） */
const HERO_HUE = '#a78bfa';

export function HeroDemo() {
  const motion = useMotionOn();
  const [round, setRound] = useState(0);
  const [text, setText] = useState('');
  const [streaming, setStreaming] = useState(true);
  const [linger, setLinger] = useState(0);
  const [blur, setBlur] = useState(true);
  const [side, setSide] = useState<ChatSide>('end');
  const [speed, setSpeed] = useState(3);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  /* 动画关着时固定显示第一组；重新打开从第一组播起 */
  const shown = motion ? round : 0;
  const full = REPLIES[shown % REPLIES.length]!;
  useEffect(() => {
    if (!motion) {
      setRound(0);
      return;
    }
    let at = 0;
    let next: ReturnType<typeof setTimeout>;
    setText('');
    setStreaming(true);
    setLinger(0);
    const id = setInterval(() => {
      at = revealStep(at, full.length, speedRef.current);
      setText(full.slice(0, at));
      if (at >= full.length) {
        clearInterval(id);
        setLinger(Date.now() + LINGER_MS);
        setStreaming(false);
        next = setTimeout(() => setRound((r) => r + 1), HOLD_MS);
      }
    }, TICK_MS);
    return () => {
      clearInterval(id);
      clearTimeout(next);
    };
  }, [round, full, motion]);
  const live = motion && streaming;
  /* 底是光面（颜色取对话部件的，光从左下角漫进来），鼠标移进去入场；气泡的毛玻璃糊开的是这层光 */
  return (
    <LitWin
      hue={HERO_HUE}
      y="100%"
      scale={3}
      bright={0.5}
      className="sp-hero-demo"
      data-hero-demo=""
    >
      <div className="sp-float sp-hero-chat">
        <ChatMentions value={{ name: '洛璃', wakeWords: ['nori'] }}>
          <div className="sc-chat-col">
            <ChatBubble
              role="other"
              side="start"
              name="小明"
              colorKey="xiaoming"
              label={TIME}
              parts={[{ kind: 'text', text: ASKS[shown % ASKS.length]! }]}
              abortMark=""
              isNew={false}
              glass={{ blur }}
            />
            <ChatBubble
              key={`${shown}-${motion}`}
              role="assistant"
              side={side}
              name="洛璃"
              label={live ? '正在回复' : TIME}
              parts={[{ kind: 'text', text: motion ? text : full }]}
              abortMark=""
              isNew={false}
              glass={{ blur }}
              live={
                motion
                  ? {
                      streamId: `sp-hero-${round}`,
                      streaming,
                      lingerUntil: linger,
                      onRevealed: (cursor) => {
                        /* 光标在视口外（页面往下滚走了）时不放：星尘画在整屏的画布上，会落在看得见的别处 */
                        const r = cursor()?.getBoundingClientRect();
                        if (r && centerInViewport(r, window.innerWidth, window.innerHeight))
                          fx.burst(r.left + r.width / 2, r.top + r.height / 2, {
                            n: 26,
                            speed: 120,
                          });
                      },
                    }
                  : undefined
              }
            />
          </div>
        </ChatMentions>
      </div>
      <div className="sp-float sp-hero-code">
        <header>Chat.tsx</header>
        <CodeLines code={heroCode({ side, blur })} numbers />
      </div>
      <div className="sp-float sp-hero-tune">
        <header>调节</header>
        <label>
          毛玻璃
          <Switch aria-label="毛玻璃" checked={blur} onChange={setBlur} />
        </label>
        <div className="sp-tune-row">
          <span>气泡位置</span>
          <Seg<ChatSide>
            label="气泡位置"
            value={side}
            items={[
              ['start', '左'],
              ['end', '右'],
            ]}
            onPick={setSide}
          />
        </div>
        <div className="sp-tune-row">
          <span>输出速度</span>
          <Slider
            size="md"
            aria-label="输出速度"
            value={speed}
            onValueChange={setSpeed}
            min={1}
            max={8}
            showValue={false}
          />
        </div>
      </div>
    </LitWin>
  );
}
