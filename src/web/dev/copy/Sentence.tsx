import { Fragment } from 'react';
import type { Part } from './api';

/** 一句字照输入框里的写法画出来，变量那几段换个颜色 */
export function Sentence({ parts, labels }: { parts: Part[]; labels: string[] }) {
  return parts.map((p, i) =>
    typeof p === 'string' ? (
      <Fragment key={i}>{p}</Fragment>
    ) : (
      <span key={i} className="cp-var">
        {labels[p.v]}
      </span>
    ),
  );
}
