import { useEffect, useRef } from 'react';
import { Button, ConfirmButton } from '@luoli/ui/controls';
import { Textarea } from '@luoli/ui/forms';
import { toast } from '@luoli/ui/overlay';
import type { PromptItem } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import {
  dropPromptDraft,
  focusPrompt,
  savePromptDraft,
  setPromptDraft,
  textOf,
  usePrompts,
} from '../../model/prompts';
import {
  checkPrompt,
  checkText,
  savedNote,
  savedToast,
  usedVariables,
  variableHint,
} from '../../model/prompts-rules';
import { problemText } from '../../model/settings-rules';
import { ErrText, Mark, useLate, useWaiting } from './parts';
import { PromptName, isDirty, promptCopy } from './PromptList';
import { PageHead, SaveBar } from './Stage';

/* 一份提示词：上面一张卡片是说明和能点了插入的变量，下面的编辑框占满剩下的高。编辑器里改了的全文是草稿，留在页面的状态里（model/prompts.ts）：
   退回去、换到别的提示词、切分组都还在。保存前面板自己先查（内容是空的、缺必需的变量、有不认识的变量，人设不查变量），不过就不能保存 */

/** 保存一份：成功后底部的提示 */
export async function savePrompt(id: string) {
  if ((await savePromptDraft(id)) === true) toast(savedToast(id));
}

/** 变量不对、不能保存时的一句 */
const BAD_VARIABLES = '变量有误，无法保存';

/** 变量的小块：必需的缺了是红的，用上了前面的点是绿的；可选的没用上是淡的 */
function VarTag({
  name,
  optional,
  used,
  onInsert,
}: {
  name: string;
  optional: boolean;
  used: boolean;
  onInsert: (v: string) => void;
}) {
  return (
    <button
      type="button"
      className="set-var"
      data-state={used ? 'used' : optional ? 'optional' : 'missing'}
      title={used ? '已使用。点击在光标处再插入一次' : '尚未使用。点击插入'}
      onClick={() => onInsert(name)}
    >
      {`{{${name}}}`}
    </button>
  );
}

/** 底下的一条：左边说保存以后怎样，或者为什么不能保存 */
function PromptBar({ item }: { item: PromptItem }) {
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const id = item.id;
  const dirty = isDirty(p, item);
  const saving = !!p.saving[id];
  const err = p.errors[id];
  const checks = dirty ? checkPrompt(id, p.drafts[id]!, item.variables) : [];
  const empty = checks.find((c) => c.code === 'empty') ?? checks.find((c) => c.code === 'too-long');
  const wrong = checks.length
    ? empty && !checks.some((c) => c.code === 'missing' || c.code === 'unknown')
      ? checkText(empty)
      : checks.some((c) => c.code === 'empty')
        ? checkText({ code: 'empty' })
        : BAD_VARIABLES
    : err?.kind === 'rejected'
      ? BAD_VARIABLES
      : err?.kind === 'refused'
        ? err.message
        : err?.kind === 'failed'
          ? problemText({ code: 'failed' }, '')
          : undefined;
  const save = useWaiting(saving, '保存', '保存中…');
  const late = useLate(saving);
  return (
    <SaveBar on={dirty}>
      <span className="set-save-title">未保存的修改</span>
      <span className="set-save-note" data-tone={wrong ? 'danger' : undefined} role="status">
        {wrong ?? savedNote(id)}
      </span>
      <span className="set-save-sp" />
      <ConfirmButton
        armedLabel="再点一次放弃"
        aria-disabled={late || undefined}
        onConfirm={() => {
          if (!saving) dropPromptDraft(id);
        }}
      >
        放弃
      </ConfirmButton>
      <Button
        {...save}
        variant="primary"
        className="set-save-yes"
        disabled={checks.length > 0}
        aria-disabled={late || down || undefined}
        title="Ctrl+S"
        onClick={() => void savePrompt(id)}
      />
    </SaveBar>
  );
}

export function PromptEditor({ id }: { id: string }) {
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const area = useRef<HTMLTextAreaElement>(null);
  const item = p.items.find((x) => x.id === id);
  // 输入框带着焦点被拿掉（退回去、切分组、关窗口）时不会有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(() => () => focusPrompt(null), [id]);
  if (!item) return null;
  const { name, use } = promptCopy(item);
  const text = textOf(p, id) ?? '';
  const saving = !!p.saving[id];
  const checks = checkPrompt(id, text, item.variables);
  const err = p.errors[id];
  // 核心服务没收时它给的话：400 带的各条（和面板自己查的相同的不重复）、别的 4xx（太长 413 等）说的那一句
  const fromServer =
    err?.kind === 'rejected'
      ? err.problems.map((x) => x.text)
      : err?.kind === 'refused'
        ? [err.message]
        : [];
  const lines = [...new Set([...checks.map(checkText), ...fromServer])];
  const used = usedVariables(text);
  const { required, optional } = item.variables;
  /** 在编辑框的光标处插入 {{变量}} */
  const insert = (v: string) => {
    const el = area.current;
    if (!el || down || saving) return;
    el.focus({ preventScroll: true });
    el.setRangeText(`{{${v}}}`, el.selectionStart, el.selectionEnd, 'end');
    setPromptDraft(id, el.value);
  };
  return (
    <>
      <PageHead title={<PromptName name={name} />}>
        {isDirty(p, item) && <Mark tone="accent">未保存</Mark>}
      </PageHead>
      <div className="set-in set-edit" data-full="">
        <div className="set-card ll-face set-about">
          {use && <p>{use}</p>}
          <div className="set-vars">
            <h4>变量</h4>
            {[...required, ...optional].map((v) => (
              <VarTag
                key={v}
                name={v}
                optional={!required.includes(v)}
                used={used.includes(v)}
                onInsert={insert}
              />
            ))}
            <span className="set-vars-tip">
              {required.length + optional.length
                ? variableHint(item.variables)
                : '此提示词无变量。'}
            </span>
            <span className="set-vars-count">{[...text].length.toLocaleString('en-US')} 字</span>
          </div>
        </div>
        <Textarea
          ref={area}
          aria-label={name}
          className="set-area set-code"
          value={text}
          fill
          spellCheck={false}
          readOnly={down || saving}
          invalid={lines.length > 0}
          onChange={(e) => setPromptDraft(id, e.target.value)}
          onFocus={() => focusPrompt(id)}
          onBlur={() => focusPrompt(null)}
        />
        {lines.length > 0 && (
          <div className="set-edit-errs">
            {lines.map((t) => (
              <ErrText key={t}>{t}</ErrText>
            ))}
          </div>
        )}
      </div>
      <PromptBar item={item} />
    </>
  );
}
