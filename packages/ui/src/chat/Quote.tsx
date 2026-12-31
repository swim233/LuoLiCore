import type { ChatQuote } from './types';

/* 气泡里最上面的引用行：转发自哪里、回复了哪一条。每一行放不下就截断，停上去看全 */
export function ChatQuotes({ quotes }: { quotes: ChatQuote[] }) {
  return (
    <div className="ll-quotes">
      {quotes.map((q, i) =>
        q.kind === 'forward' ? (
          <div className="ll-quote-fwd" title={q.text} key={i}>
            {q.text}
          </div>
        ) : (
          <div
            className="ll-quote"
            title={`${q.label} ${q.name}${q.note ?? ''}${q.text ? '：' + q.text : ''}`}
            key={i}
          >
            <div className="ll-quote-head">
              {q.label} {q.name}
              {q.note}
            </div>
            {q.text && <div className="ll-quote-text">{q.text}</div>}
          </div>
        ),
      )}
    </div>
  );
}
