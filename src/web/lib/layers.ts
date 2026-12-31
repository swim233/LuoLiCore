/* 盖在面板上面的一层，Esc 和点外面都先收它们。
   开着的菜单、下拉和弹出框用 .ll-pop[data-open] 认：下拉收起以后窗体还藏在页面里。钮滚出去、跟着藏起来的不算（data-anchor-hidden） */
const POP = '[data-open]:not([data-anchor-hidden]) > .ll-pop';

/** 看图层、对话框、资料卡（收起的动画还没放完也算），开着的菜单、下拉和弹出框 */
export const LAYERS = `.ll-viewer, .ll-dialog, .ll-profile, ${POP}`;

/** 有没有菜单、下拉、弹出框开着 */
export const popOpen = () => !!document.querySelector(POP);
