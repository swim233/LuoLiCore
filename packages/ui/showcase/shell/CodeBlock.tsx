import { useEffect, useRef, useState } from 'react';
import { copyText } from '../../src/clipboard';
import { Button } from '../../src/controls';
import { IconCheck } from '../../src/icons';
import { tokenize } from '../lib/highlight';

/* 代码的几张卡片：着色的代码、带「复制」的卡片。着色的规则在 lib/highlight.ts，这里只把它画成元素 */

/** 复制：成功以后 done 为 true，约 1.4 秒后变回去 */
export function useCopied() {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (text: string) => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setDone(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 1400);
    });
  };
  return [done, copy] as const;
}

/** 复制的钮：复制以后写「已复制」 */
export function CopyButton({
  text,
  done,
  copy,
}: {
  text: string;
  done: boolean;
  copy: (text: string) => void;
}) {
  return (
    <Button size="sm" variant="ghost" onClick={() => copy(text)}>
      {done && <IconCheck />}
      {done ? '已复制' : '复制'}
    </Button>
  );
}

/** 一段着色的代码；numbers 为 true 时带行号 */
export function CodeLines({ code, numbers }: { code: string; numbers?: boolean }) {
  return (
    <pre className="sp-pre" data-numbers={numbers ? '' : undefined}>
      <code>
        {code.split('\n').map((line, i) => (
          <span className="sp-ln" key={i}>
            {numbers && <i>{i + 1}</i>}
            {tokenize(line).map((t, j) =>
              t.kind ? (
                <span key={j} data-t={t.kind}>
                  {t.text}
                </span>
              ) : (
                t.text
              ),
            )}
          </span>
        ))}
      </code>
    </pre>
  );
}

/** 一张代码卡片：标题、复制、着色的代码 */
export function CodeCard({
  title,
  code,
  numbers,
}: {
  title: string;
  code: string;
  numbers?: boolean;
}) {
  const [done, copy] = useCopied();
  return (
    <section className="sp-card" data-card={title}>
      <header className="sp-card-head">
        <h3>{title}</h3>
        <CopyButton text={code} done={done} copy={copy} />
      </header>
      <CodeLines code={code} numbers={numbers} />
    </section>
  );
}
