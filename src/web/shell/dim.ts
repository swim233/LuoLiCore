import { link } from '../model/link';

/* 和核心服务的连接断了（link 的 down；「加载中」不算）时，整页的光面压暗：根元素加 data-lit-dim，库的 lit.css 把光收到三成、不再挪
   （参数在库的 tokens.css：--ll-lit-dim-glow、--ll-lit-dur-dim、--ll-lit-dim-hue）；颜色由 state/desk.ts 的 hueOf 换成灰蓝，入场由 shell/lit.ts 挡住。
   桌面卡片、胶囊、全屏窗口、「此刻」浮起、灵动岛、消失时的空壳、形变的复制层都是库的光面，一个属性管全部。 */
export const dimmed = () => link.get().phase === 'down';

/** 启动时调一次：跟着连接的状态加、去掉根元素上的 data-lit-dim */
export function installDim() {
  const root = document.documentElement;
  const sync = () => root.toggleAttribute('data-lit-dim', dimmed());
  link.subscribe(sync);
  sync();
}
