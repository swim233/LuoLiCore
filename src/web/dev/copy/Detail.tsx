import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Button, Code, Dot, Tag } from '@luoli/ui/controls';
import { Textarea } from '@luoli/ui/forms';
import {
  isEmpty,
  longestText,
  problems,
  spaceHints,
  textKey,
  toParts,
  toText,
  varCounts,
} from './parts';
import { originalLabels } from './rows';
import type { Draft, Row } from './rows';
import { Sentence } from './Sentence';
import { LOST, discard, edit, save, setFilter, undo } from './store';

/* 下面的一块：选中的那一句 */

const EMPTY =
  '新文为空，此处不显示文字。原有的位置和间距可能保留；用作控件名称的，读屏软件将无法读出。';

function Section({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="cp-sec">
      <h3 className="cp-sec-name">{name}</h3>
      {children}
    </section>
  );
}

export function Detail({
  row,
  draft,
  note,
  busy,
  down,
  areas,
}: {
  row: Row | undefined;
  draft: Draft | undefined;
  note: string;
  busy: boolean;
  down: boolean;
  areas: Map<string, string>;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  // 换了一句：光标放到末尾（不抢焦点），还没点进编辑框就点变量时插在最后
  useLayoutEffect(() => {
    const el = input.current;
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [row?.key]);

  if (!row) return null;

  const { entry, change, labels } = row;
  const locked = entry?.locked;
  // 已并入、对不上位的改动只能看和撤销
  const editable = entry !== undefined || draft !== undefined;
  const text = draft?.text ?? toText(row.parts, labels);
  const next = toParts(text, labels);
  const wrong = draft ? problems(next, labels) : [];
  const counts = varCounts(next, labels.length);
  const vars = entry?.vars ?? change?.vars ?? draft?.entry.vars ?? [];
  const canSave = !!draft && !!entry && locked === undefined && wrong.length === 0 && !down;
  const readOnly = locked !== undefined || !entry;
  const lost = draft !== undefined && !entry;
  // 面板上的字几乎都是一行：原文没有换行的，回车多半是按错了
  const oneLine = !toText(row.original, originalLabels(row)).includes('\n');

  const insert = (label: string) => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.setRangeText(label, el.selectionStart, el.selectionEnd, 'end');
    edit(row, el.value);
  };

  return (
    <div
      className="cp-detail"
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return;
        // 输入法组词中的回车不算
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.ctrlKey) {
          e.preventDefault();
          void save(row.key);
        } else if (oneLine && e.target === input.current) e.preventDefault();
      }}
    >
      <div className="cp-detail-scroll ll-scrollbar">
        <Section name="原文">
          <p className="cp-original">
            <Sentence parts={row.original} labels={originalLabels(row)} />
          </p>
        </Section>

        <Section name="新文">
          {editable ? (
            <Textarea
              key={row.key}
              ref={input}
              className={readOnly ? 'cp-readonly' : undefined}
              aria-label="新文"
              minRows={2}
              maxRows={6}
              spellCheck={false}
              value={text}
              readOnly={readOnly}
              invalid={wrong.length > 0}
              onChange={(e) => edit(row, e.target.value)}
            />
          ) : (
            <p className="cp-original">
              <Sentence parts={row.parts} labels={labels} />
            </p>
          )}
          {wrong.map((t) => (
            <p key={t} className="cp-err" role="alert">
              {t}
            </p>
          ))}
          {(note || lost) && (
            <p className="cp-err" role="alert">
              {lost ? LOST : note}
            </p>
          )}
          {/* 带变量的整句清空了存不了，上面已经说缺哪个变量 */}
          {isEmpty(next) && wrong.length === 0 && <p className="cp-warn">{EMPTY}</p>}
          {draft &&
            spaceHints(row.original, next).map((t) => (
              <p key={t} className="cp-warn">
                {t}
              </p>
            ))}
          {locked !== undefined && (
            <p className="cp-hint">
              <Tag>不可修改</Tag>
              {locked}
            </p>
          )}
        </Section>

        {vars.length > 0 && editable && (
          <Section name="变量">
            <p className="cp-hint">每个变量须出现一次。点击插入。</p>
            <ul className="cp-vars">
              {vars.map((v, i) => (
                <li key={labels[i]} className="cp-varline">
                  <Button
                    size="sm"
                    variant={counts[i] === 1 ? undefined : 'danger'}
                    title={v.code}
                    disabled={readOnly}
                    onClick={() => insert(labels[i]!)}
                  >
                    <Dot tone={counts[i] === 1 ? 'ok' : 'danger'} />
                    {labels[i]}
                  </Button>
                  {labels[i] !== `{${v.code}}` && <Code title={v.code}>{v.code}</Code>}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {entry && (entry.same > 0 || entry.service.length > 0 || entry.tests.length > 0) && (
          <div className="cp-notes">
            {entry.same > 0 && (
              <p className="cp-hint">
                另有 {entry.same} 处文字相同，本次仅修改此处。
                <Button
                  size="xs"
                  // 搜索框里填上其中的一段字：看得出列表在按什么列，清掉它就回到整个列表
                  onClick={() =>
                    setFilter({
                      only: 'all',
                      area: '',
                      query: longestText(row.parts),
                      exact: textKey(row.parts),
                    })
                  }
                >
                  查看
                </Button>
              </p>
            )}
            {entry.service.length > 0 && (
              <div>
                <p className="cp-hint">核心服务另有相同的文字，修改后两边不同。</p>
                {entry.service.map((f) => (
                  <p key={f} className="cp-path">
                    {f}
                  </p>
                ))}
              </div>
            )}
            {entry.tests.length > 0 && (
              <p className="cp-hint">
                {entry.tests.length} 处测试包含此文字，提交前由 Claude 修改。
              </p>
            )}
          </div>
        )}

        <Section name="位置">
          <p className="cp-path">
            {row.file}
            {entry ? `:${entry.line}` : ''}
            <span className="cp-where">{areas.get(row.area) ?? row.area}</span>
          </p>
          {entry && <pre className="cp-code ll-scrollbar">{entry.context}</pre>}
        </Section>
      </div>

      <div className="cp-actions">
        {change && (
          <Button
            size="md"
            aria-disabled={busy || down || undefined}
            onClick={() => void undo(row)}
          >
            撤销修改
          </Button>
        )}
        <span className="cp-space" />
        {editable && (
          <>
            <Button variant="ghost" disabled={!draft} onClick={() => discard(row.key)}>
              放弃
            </Button>
            <Button
              variant="primary"
              title="Ctrl+Enter"
              disabled={!canSave}
              aria-disabled={busy || undefined}
              onClick={() => void save(row.key)}
            >
              保存
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
