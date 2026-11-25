import { useEffect, useRef } from 'react';
import { Button, Chevron, ConfirmButton, Dot, RowButton, Tag } from '@luoli/ui/controls';
import { Textarea } from '@luoli/ui/forms';
import { IconChevronLeft } from '@luoli/ui/icons';
import { useGlide } from '@luoli/ui/scroll';
import type { PromptItem } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import {
  dropPromptDraft,
  focusPrompt,
  openPrompt,
  savePromptDraft,
  setPromptDraft,
  textOf,
  usePrompts,
} from '../../model/prompts';
import {
  PERSONA,
  checkPrompt,
  checkText,
  isPromptDraft,
  usedVariables,
  variableHint,
} from '../../model/prompts-rules';
import { problemText } from '../../model/settings-rules';
import { toast } from '../../state/ui';
import { ErrLine } from './rows';
import { PROMPT_COPY } from './schema';

/* 提示词：列表（人设一节、内置提示词一节），点一行进编辑器。编辑器里改了的全文是草稿，留在页面的状态里（model/prompts.ts）；
   改了以后编辑器底下浮出保存条（放弃、保存，Ctrl+S 也行）。变量在编辑器里是能点了插入的小标签；
   保存前面板自己先查（内容是空的、缺必需的变量、有不认识的变量，人设不查变量），不过就不能保存。 */

const copyOf = (item: PromptItem) => PROMPT_COPY[item.id] ?? { name: item.id, use: '' };

/** 保存一份：成功后底部的提示 */
export async function savePrompt(id: string) {
  if ((await savePromptDraft(id)) === true) toast('已保存，自下一次回复起生效');
}

/* ---------- 列表 ---------- */

function PromptRows({ list, label }: { list: PromptItem[]; label: string }) {
  const p = usePrompts();
  const g = useGlide('.ll-row');
  return (
    <div
      className="st-card st-list"
      role="list"
      aria-label={label}
      ref={(el) => void (g.list.current = el)}
    >
      <i className="ll-glide" ref={(el) => void (g.glide.current = el)} aria-hidden="true" />
      {list.map((item) => {
        const copy = copyOf(item);
        const draft = item.id in p.drafts && isPromptDraft(item, p.drafts[item.id]!);
        return (
          <RowButton
            key={item.id}
            role="listitem"
            className="st-prow"
            title={
              <>
                {copy.name}
                <code className="st-path">{item.file}</code>
              </>
            }
            sub={copy.use}
            side={
              <>
                {draft && <Tag tone="accent">未保存</Tag>}
                <Chevron />
              </>
            }
            onClick={() => openPrompt(item.id)}
          />
        );
      })}
    </div>
  );
}

function PromptList({ items }: { items: PromptItem[] }) {
  const persona = items.filter((x) => x.id === PERSONA);
  const builtin = items.filter((x) => x.id !== PERSONA);
  return (
    <>
      {persona.length > 0 && (
        <section className="st-sec">
          <header className="st-sec-h">
            <h4>人设</h4>
          </header>
          <PromptRows list={persona} label="人设" />
        </section>
      )}
      {builtin.length > 0 && (
        <section className="st-sec">
          <header className="st-sec-h">
            <h4>内置提示词</h4>
            <span>保存时检查变量，缺少必需的、存在未知的，均不能保存。</span>
          </header>
          <PromptRows list={builtin} label="内置提示词" />
        </section>
      )}
    </>
  );
}

/* ---------- 编辑器 ---------- */

/** 变量的小标签：必需的缺了是红的，用上了是平常的；可选的一律淡一档（用没用上看前面的小点）。点一下在光标处插入 */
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
    <Button
      size="sm"
      className="st-var"
      variant={optional ? 'ghost' : used ? undefined : 'danger'}
      data-optional={optional ? '' : undefined}
      title={used ? '已使用。点击在光标处再插入一次' : '尚未使用。点击插入'}
      onClick={() => onInsert(name)}
    >
      <Dot tone={used ? 'ok' : optional ? undefined : 'danger'} />
      {`{{${name}}}`}
    </Button>
  );
}

function PromptEditor({ item }: { item: PromptItem }) {
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const area = useRef<HTMLTextAreaElement>(null);
  const id = item.id;
  const copy = copyOf(item);
  const text = textOf(p, id) ?? '';
  const saving = !!p.saving[id];
  const used = usedVariables(text);
  const checks = checkPrompt(id, text, item.variables);
  const err = p.errors[id];
  // 核心服务没收时它给的话：400 带的各条（和面板自己查的相同的不重复）、别的 4xx（太长 413 等）说的那一句
  const fromServer =
    err?.kind === 'rejected'
      ? err.problems.map((x) => x.text)
      : err?.kind === 'refused'
        ? [err.message]
        : [];
  const shown = new Set(checks.map(checkText));
  const lines = [...checks.map(checkText), ...fromServer.filter((t) => !shown.has(t))];
  const { required, optional } = item.variables;
  // 输入框带着焦点被拿掉（切分组、关全屏）时不会有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(() => () => focusPrompt(null), []);
  const insert = (v: string) => {
    const el = area.current;
    if (!el || down || saving) return;
    el.focus();
    el.setRangeText(`{{${v}}}`, el.selectionStart, el.selectionEnd, 'end');
    setPromptDraft(id, el.value);
  };
  return (
    <>
      <div className="st-back">
        <Button variant="ghost" size="sm" onClick={() => openPrompt(null)}>
          <IconChevronLeft /> 提示词
        </Button>
      </div>
      <header className="st-head">
        <h3>{copy.name}</h3>
        <p>
          {copy.use}
          <code className="st-path st-path-head">{item.file}</code>
        </p>
      </header>
      <div className="st-vars">
        <span className="st-vars-cap">变量</span>
        {required.length + optional.length > 0 ? (
          <>
            {required.map((v) => (
              <VarTag key={v} name={v} optional={false} used={used.includes(v)} onInsert={insert} />
            ))}
            {optional.map((v) => (
              <VarTag key={v} name={v} optional used={used.includes(v)} onInsert={insert} />
            ))}
            <span className="st-vars-none">{variableHint(item.variables)}</span>
          </>
        ) : (
          <span className="st-vars-none">此提示词没有变量。</span>
        )}
      </div>
      <div className="st-editor" data-key={'prompt.' + id}>
        <Textarea
          ref={area}
          aria-label={copy.name}
          className="st-editor-area"
          value={text}
          minRows={10}
          maxRows={24}
          count
          spellCheck={false}
          readOnly={down || saving}
          invalid={lines.length > 0}
          onChange={(e) => setPromptDraft(id, e.target.value)}
          onFocus={() => focusPrompt(id)}
          onBlur={() => focusPrompt(null)}
        />
        {lines.map((t) => (
          <ErrLine key={t}>{t}</ErrLine>
        ))}
      </div>
    </>
  );
}

/** 「提示词」分组的内容：打开着一份就是编辑器，否则是列表 */
export function PromptsBody() {
  const p = usePrompts();
  const item = p.items.find((x) => x.id === p.open);
  if (item) return <PromptEditor item={item} />;
  return <PromptList items={p.items} />;
}

/* ---------- 编辑器底下浮着的保存条 ---------- */

/** 打开着的那一份有没保存的修改时浮出：左边标题和说明，右边「放弃」「保存」。放在窗格底部浮着的那一层 */
export function EditorBar({ active }: { active: boolean }) {
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const id = active ? p.open : null;
  const item = id ? p.items.find((x) => x.id === id) : undefined;
  const dirty = !!item && id! in p.drafts && isPromptDraft(item, p.drafts[id!]!);
  const saving = !!id && !!p.saving[id];
  const err = id ? p.errors[id] : undefined;
  const checks = item && dirty ? checkPrompt(item.id, p.drafts[item.id]!, item.variables) : [];
  let note = '保存后，自下一次回复或摘要起生效';
  let bad = false;
  if (down) note = '连接中断，重连后可保存';
  else if (checks.some((c) => c.code === 'empty')) {
    note = checkText({ code: 'empty' });
    bad = true;
  } else if (checks.some((c) => c.code === 'missing' || c.code === 'unknown')) {
    note = '变量有误，无法保存';
    bad = true;
  } else if (checks.some((c) => c.code === 'too-long')) {
    note = checkText({ code: 'too-long' });
    bad = true;
  } else if (err?.kind === 'rejected') {
    note = '变量有误，无法保存';
    bad = true;
  } else if (err?.kind === 'refused') {
    note = err.message;
    bad = true;
  } else if (err?.kind === 'failed') {
    note = problemText({ code: 'failed' }, '');
    bad = true;
  }
  return (
    <div className="st-bar-wrap" data-on={dirty ? '' : undefined} inert={!dirty}>
      <div className="st-bar-clip">
        <div
          className="st-bar ll-glass"
          role="region"
          aria-label="未保存的修改"
          data-tone={bad ? 'danger' : undefined}
        >
          <span className="st-bar-title">
            <Dot tone="accent" />
            未保存的修改
          </span>
          <span className="st-bar-note" role="status">
            {note}
          </span>
          <span className="st-bar-sp" />
          <ConfirmButton
            variant="ghost"
            armedLabel="再点一次放弃"
            disabled={saving}
            onConfirm={() => id && dropPromptDraft(id)}
          >
            放弃
          </ConfirmButton>
          <Button
            variant="primary"
            disabled={saving || down || checks.length > 0}
            title="Ctrl+S"
            onClick={() => id && void savePrompt(id)}
          >
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </div>
  );
}
