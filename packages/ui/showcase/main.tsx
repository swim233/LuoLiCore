import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource-variable/geist';
import '@fontsource-variable/noto-sans-sc';
import { createRoot } from 'react-dom/client';
import '../src/styles.css';
import '../src/chat/chat.css';
import '../src/fx/fx.css';
import '../src/easing';
import './showcase.css';
import './showcase-chat.css';
import './showcase-fx.css';
import './shell.css';
import './page.css';
import './home.css';
import { installBubbleFrame } from '../src/chat';
import { sky } from '../src/fx';
import { startLitGrain } from '../src/lit';
import { motionOn, subscribeMotion } from '../src/motion';
import { startSkyStars } from '../src/sky-stars';
import { App } from './App';
import { runAnimCheck } from './lib/anim-check';
import { bumpCss } from './lib/css-read';
import { installForcedStates } from './lib/force-states';
import { setWheelEase } from './lib/wheel-demo';
import { runSkyCheck } from './lib/sky-check';
import './lib/prefs';

/* 展示页的入口：只引库（../src/…）和展示页自己的文件，不引 src/ 下面板、core、服务的任何东西。
   - 库的样式（变量，在 @layer 里）和 easing（往 head 写动画的那几个变量）先引，展示页自己的样式（不在层里，天然盖过库的）最后引，
     各块的样式在前、外壳的 shell.css、组件页零件的 page.css 和首页的 home.css 在最后；字体（Geist 给外壳用，中文和等宽照旧）随页面带，不请求外部地址；
   - 动画开关变了，根元素上的 motion / still 类跟着换（照面板的做法）；
   - 夜空窗口的星点贴图启动时画好（startSkyStars，所有「夜空窗口」的底从这里起带星点）；光面的抖动贴图也是（startLitGrain，写进 --ll-lit-grain；浏览器缩放、换屏幕时库自己重算大小，展示页顶栏的缩放它不知道，
     光面那一块的样式里（showcase.css 的 .sc-lit-*）自己把贴图的显示大小除回缩放）；
   - 滚轮缓动（installWheel）启动时装上，「滚轮缓动」一页里的开关能拆掉、再装上；
   - 动画变量、星点贴图参数的一致性检查，「强制悬停 / 焦点」的样式复制，在页面加载后和样式热更新后各跑一次 */
const applyMotion = () => {
  const r = document.documentElement;
  r.classList.toggle('motion', motionOn());
  r.classList.toggle('still', !motionOn());
  sky.sync(); // 背景星空：关了就停在一帧静态图，开了接着动（还没启动时什么也不做）
};
applyMotion();
subscribeMotion(applyMotion);
startSkyStars();
startLitGrain();
/* 滚轮缓动：展示页默认也装上，「滚轮缓动」页里有开关能拆掉对比 */
setWheelEase(true);
/* 气泡外框的补间：展示页没有大动画，不用 busy */
installBubbleFrame();

const refresh = () => {
  runAnimCheck();
  runSkyCheck();
  installForcedStates();
  bumpCss();
};
refresh();
if (import.meta.hot) import.meta.hot.on('vite:afterUpdate', refresh);

createRoot(document.getElementById('root')!).render(<App />);
