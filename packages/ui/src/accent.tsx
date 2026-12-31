/* 每个窗口各自的强调色已经没有了，全库只有一种靛蓝。src/web/model 里打开看图层、资料的地方还带着这个参数，
   留着类型和一个永远返回 null 的函数，等 model 里去掉参数时一起删。 */
export interface Accent {
  accent: string;
  state?: string;
}
export const useAccent = (): Accent | null => null;
