import type { Table } from '../pages/types';

/* 属性表、方法表卡片的内容：一张表一张卡片，标题是「属性」或「方法」，几张表时后面跟组件名（等宽字）。
   「其余属性」那一行排在最后，计入「N 项」。不碰 DOM、不用 React，测试在 tables.test.ts。 */
export interface TableRow {
  key: string;
  /** 名称那一格：方法表写完整的写法（fx.burst(x, y, options?)） */
  name: string;
  type: string;
  def: string | undefined;
}
export interface TableCard {
  /** 卡片的标题 */
  title: '属性' | '方法';
  /** 这张表讲的组件名（页上只有一张表时没有） */
  of: string | undefined;
  rows: readonly TableRow[];
}

/** 几张表排成几张卡片；没有表时没有卡片 */
export function tableCards(tables: readonly Table[]): TableCard[] {
  return tables.map((t) => {
    const rows: TableRow[] = t.rows.map((r) => ({
      key: r.name,
      name: 'sig' in r ? r.sig : r.name,
      type: r.type,
      def: r.def,
    }));
    if (t.kind === 'props' && t.rest)
      rows.push({ key: '其余属性', name: '其余属性', type: t.rest, def: undefined });
    return { title: t.kind === 'methods' ? '方法' : '属性', of: t.of, rows };
  });
}
