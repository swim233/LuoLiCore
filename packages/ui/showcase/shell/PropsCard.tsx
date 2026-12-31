import { tableCards } from '../lib/tables';
import type { TableCard } from '../lib/tables';
import type { Table } from '../pages/types';

/* 属性表（组件）或方法表（toast 这样有方法的）：三列，名称、类型、默认值，没有的格子写「—」，不写说明。
   「其余属性」那一行排在最后；右边写「N 项」（含这一行）。
   一页可以没有表、也可以有几张（一个组件一张）：几张时每张的标题是「属性」后面跟组件名（等宽字）。 */
function Card({ card }: { card: TableCard }) {
  return (
    <section className="sp-card" data-card={card.title} data-of={card.of}>
      <header className="sp-card-head">
        <h3>
          {card.title}
          {card.of && <code>{card.of}</code>}
        </h3>
        <span className="sp-count">{card.rows.length} 项</span>
      </header>
      <div className="sp-table-wrap">
        <table className="sp-table">
          <thead>
            <tr>
              <th>{card.title}</th>
              <th>类型</th>
              <th>默认值</th>
            </tr>
          </thead>
          <tbody>
            {card.rows.map((r) => (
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

export function PropsCard({ tables }: { tables: readonly Table[] }) {
  return (
    <>
      {tableCards(tables).map((card, i) => (
        <Card key={`${card.of ?? ''}:${i}`} card={card} />
      ))}
    </>
  );
}
