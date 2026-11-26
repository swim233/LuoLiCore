import { HeroDemo } from './HeroDemo';
import { Tiles } from './Tiles';

/* 首页：首屏（标题加两个按钮样子的链接）、活的演示、六张能玩的格子。
   整宽、最宽 1320 居中，没有左边那一列；版面按容器的宽度排（.sp-home 是容器），不看视口：展示页的缩放作用在 .sc-body 上。
   进页的动效用外壳那一套（.sp-enter，只往前填）：三块依次升上来 */
export function Home() {
  return (
    <div className="sp-home sp-enter">
      <header className="sp-hero">
        <h1>洛璃面板的组件库</h1>
        <div className="sp-hero-cta">
          <a className="sp-cta" href="#button">
            组件
          </a>
          <a className="sp-cta" data-kind="line" href="#tokens">
            设计变量
          </a>
        </div>
      </header>
      <HeroDemo />
      <Tiles />
    </div>
  );
}
