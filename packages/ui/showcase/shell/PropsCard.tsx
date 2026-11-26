import type { Table } from '../pages/types';

/* 属性表（组件）或方法表（星尘这样只有方法的）：三列，名称、类型、默认值，没有的格子写「—」，不写说明。
   「其余属性」那一行排在最后；右边写「N 项」（含这一行） */
export function PropsCard({ table }: { table: Table }) {
  const title = table.kind === 'methods' ? '方法' : '属性';
  const rows = table.rows.map((r) => ({
    key: r.name,
    name: 'sig' in r ? r.sig : r.name,
    type: r.type,
    def: r.def,
  }));
  if (table.kind === 'props' && table.rest)
    rows.push({ key: '其余属性', name: '其余属性', type: table.rest, def: undefined });
  return (
    <section className="sp-card" data-card={title}>
      <header className="sp-card-head">
        <h3>{title}</h3>
        <span className="sp-count">{rows.length} 项</span>
      </header>
      <div className="sp-table-wrap">
        <table className="sp-table">
          <thead>
            <tr>
              <th>{title}</th>
              <th>类型</th>
              <th>默认值</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td data-col="name">{r.name}</td>
                <td data-col="type">{r.type || '—'}</td>
                <td data-col="def">{r.def ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
