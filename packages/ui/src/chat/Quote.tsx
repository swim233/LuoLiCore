import type { CSSProperties } from 'react';
import { colorOf } from './colors';
import type { ChatQuote } from './types';

/* 气泡里最上面的引用行（转发自、回复），写在 .ll-bubble-in 里、正文的前面。样式见 bubble.css 的「引用行」。
   - 转发：一行次要的小字；
   - 回复：一块淡淡的底色（这个人名字的颜色），左边一道竖线，名称一行（颜色取自 colorKey，和气泡上发言人的名字一样），下面是内容的一行；
   每一行放不下就截断，悬停（title）看全；这几行只跟着气泡的宽度截断，不决定气泡的宽度（样式里用 contain: inline-size）。 */
export function ChatQuotes({ quotes }: { quotes: ChatQuote[] }) {
  return (
    <div className="ll-quotes">
      {quotes.map((q, i) => {
        if (q.kind === 'forward')
          return (
            <div className="ll-quote" data-kind="forward" title={q.text} key={i}>
              {q.text}
            </div>
          );
        const title = `${q.label} ${q.name}${q.note ?? ''}${q.text ? '：' + q.text : ''}`;
        return (
          <div
            className="ll-quote"
            data-kind="reply"
            data-assistant={q.assistant ? '' : undefined}
            style={
              !q.assistant
                ? ({ '--ll-quote-who': colorOf(q.colorKey ?? '') } as CSSProperties)
                : undefined
            }
            title={title}
            key={i}
          >
            <div className="ll-quote-head">
              {q.label} <b>{q.name}</b>
              {q.note && <span className="ll-quote-note">{q.note}</span>}
            </div>
            {q.text && <div className="ll-quote-text">{q.text}</div>}
          </div>
        );
      })}
    </div>
  );
}
