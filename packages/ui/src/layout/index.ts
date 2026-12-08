/* 版面：窗口的骨架（Window、Col、ColHead、HeadLine、ColScroll）、名称和值（Kv）、设置行（SetRow）。
   样式在这个目录下的 css 文件里，由 ../styles.css 引。入口加载时不碰 DOM。 */
export { Col, ColHead, ColScroll, HeadLine, Window } from './Window';
export type { ColProps, ColScrollProps, WindowProps } from './Window';
export { Kv, KvItem } from './Kv';
export type { KvItemProps, KvProps } from './Kv';
export { SetRow } from './SetRow';
export type { SetRowProps } from './SetRow';
