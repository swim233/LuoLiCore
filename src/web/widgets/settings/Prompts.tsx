import { useEffect } from 'react';
import {
  Button,
  Chevron,
  ConfirmButton,
  Dot,
  RowButton,
  RowList,
  Tag,
  Title,
} from '@luoli/ui/controls';
import { Textarea } from '@luoli/ui/forms';
import { IconChevronLeft } from '@luoli/ui/icons';
import { ColHead, ColScroll, Kv, KvItem } from '@luoli/ui/layout';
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
  PERSONA,
  checkPrompt,
  checkText,
  isPromptDraft,
  promptOrigin,
  savedNote,
  savedToast,
  usedVariables,
  variableHint,
} from '../../model/prompts-rules';
import { problemText } from '../../model/settings-rules';
import { closeDetail } from '../../model/settings-nav';
import { DetailBar, DetailShell } from './Detail';
import { SecBlock } from './parts';
import { usePick } from './pick';
import { ErrLine } from './rows';
import { PROMPT_COPY } from './schema';

/* 提示词：主栏是列表（人设一节、内置提示词一节），点一行，主栏换成这一份的编辑器：左上角「返回」、名字和标签，下面是编辑框（占满主栏的宽，最宽 960、居中），
   改了以后底下升起「放弃 · 保存」一条（Ctrl+S 也行）；右栏是这一份的说明、能点了插入的变量、来历。
   选中的是哪一份在 model/settings-nav.ts（选中就是在编辑，返回、右栏的「×」、Esc 都是关掉选中）。编辑器里改了的全文是草稿，留在页面的状态里
   （model/prompts.ts）：返回、换到别的提示词、切分组都还在，有草稿的那一份在列表里标「未保存」。
   保存前面板自己先查（内容是空的、缺必需的变量、有不认识的变量，人设不查变量），不过就不能保存。 */

const copyOf = (item: PromptItem) => PROMPT_COPY[item.id] ?? { name: item.id, use: '' };

/** 保存一份：成功后底部的提示 */
export async function savePrompt(id: string) {
  if ((await savePromptDraft(id)) === true) toast(savedToast(id));
}

/** 变量不对、不能保存时的一句（编辑器底下的操作条） */
const BAD_VARIABLES = '变量有误，无法保存';

/** 这份提示词有没有改了没存的草稿 */
const isDirty = (p: { drafts: Record<string, string> }, item: PromptItem) =>
  item.id in p.drafts && isPromptDraft(item, p.drafts[item.id]!);

/* ---------- 列表 ---------- */

function PromptRow({ item }: { item: PromptItem }) {
  const p = usePrompts();
  const pick = usePick({ t: 'prompt', id: item.id });
  const copy = copyOf(item);
  const draft = isDirty(p, item);
  return (
    <RowButton
      role="listitem"
      className="set-prow"
      data-pick={pick.mark}
      title={
        <>
          {copy.name}
          <code className="st-path">{item.file}</code>
        </>
      }
      sub={copy.use}
      side={
        <>
          {draft && <Tag tone="state">未保存</Tag>}
          <Chevron edge="end" />
        </>
      }
      onClick={pick.onPick}
    />
  );
}

function PromptRows({ list, label }: { list: PromptItem[]; label: string }) {
  return (
    <RowList role="list" aria-label={label}>
      {list.map((item) => (
        <PromptRow key={item.id} item={item} />
      ))}
    </RowList>
  );
}

export function PromptList({ items }: { items: PromptItem[] }) {
  const persona = items.filter((x) => x.id === PERSONA);
  const builtin = items.filter((x) => x.id !== PERSONA);
  return (
    <>
      {persona.length > 0 && (
        <SecBlock title="人设">
          <PromptRows list={persona} label="人设" />
        </SecBlock>
      )}
      {builtin.length > 0 && (
        <SecBlock title="内置提示词" note="保存时检查变量，缺少必需的、存在未知的，均不能保存。">
          <PromptRows list={builtin} label="内置提示词" />
        </SecBlock>
      )}
    </>
  );
}

/* ---------- 编辑器 ---------- */

/* 右栏的变量标签点了要插到主栏编辑框的光标处：编辑框挂上时把自己登记在这里（一次只有一个编辑器） */
let target: { id: string; el: HTMLTextAreaElement } | null = null;

/** 在这一份的编辑框光标处插入 {{变量}}（编辑器没开着时什么都不做） */
function insertVariable(id: string, name: string) {
  const el = target?.id === id ? target.el : null;
  if (!el) return;
  el.focus();
  el.setRangeText(`{{${name}}}`, el.selectionStart, el.selectionEnd, 'end');
  setPromptDraft(id, el.value);
}

/** 主栏的栏头：「返回」、名字、有草稿时标签「未保存」（文件在右栏的「来历」里） */
function EditorHead({ item }: { item: PromptItem }) {
  const p = usePrompts();
  const copy = copyOf(item);
  const dirty = isDirty(p, item);
  return (
    <ColHead>
      <div className="set-edhead">
        <Button
          size="sm"
          variant="ghost"
          className="set-back"
          title="返回（Esc）"
          onClick={closeDetail}
        >
          <IconChevronLeft />
          返回
        </Button>
        <Title level="page" className="set-ed-title">
          <span title={copy.name}>{copy.name}</span>
        </Title>
        {dirty && <Tag tone="state">未保存</Tag>}
      </div>
    </ColHead>
  );
}

/** 编辑器底下的操作条：改了以后升起，左边说明（出错时红字），右边「放弃」「保存」 */
function PromptBar({ item }: { item: PromptItem }) {
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const id = item.id;
  const dirty = isDirty(p, item);
  const saving = !!p.saving[id];
  const err = p.errors[id];
  const checks = dirty ? checkPrompt(id, p.drafts[id]!, item.variables) : [];
  let note = savedNote(id);
  let bad = false;
  if (checks.some((c) => c.code === 'empty')) {
    note = checkText({ code: 'empty' });
    bad = true;
  } else if (checks.some((c) => c.code === 'missing' || c.code === 'unknown')) {
    note = BAD_VARIABLES;
    bad = true;
  } else if (checks.some((c) => c.code === 'too-long')) {
    note = checkText({ code: 'too-long' });
    bad = true;
  } else if (err?.kind === 'rejected') {
    note = BAD_VARIABLES;
    bad = true;
  } else if (err?.kind === 'refused') {
    note = err.message;
    bad = true;
  } else if (err?.kind === 'failed') {
    note = problemText({ code: 'failed' }, '');
    bad = true;
  }
  return (
    <DetailBar
      on={dirty}
      label="未保存的修改"
      tone={bad ? 'danger' : undefined}
      className="set-ed-bar"
    >
      <span className="st-bar-title">
        <Dot tone="state" />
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
        onConfirm={() => dropPromptDraft(id)}
      >
        放弃
      </ConfirmButton>
      <Button
        variant="primary"
        disabled={checks.length > 0}
        aria-disabled={saving || down || undefined}
        title="Ctrl+S"
        onClick={() => void savePrompt(id)}
      >
        {saving ? '保存中…' : '保存'}
      </Button>
    </DetailBar>
  );
}

/** 主栏里的编辑器：栏头、编辑框（占满剩下的高度）和出错的话、底下的操作条 */
export function PromptEditor({ id }: { id: string }) {
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const item = p.items.find((x) => x.id === id);
  // 输入框带着焦点被拿掉（返回、换了选中项、切分组、关全屏）时不会有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(
    () => () => {
      focusPrompt(null);
      if (target?.id === id) target = null;
    },
    [id],
  );
  if (!item) return null;
  const copy = copyOf(item);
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
  const shown = new Set(checks.map(checkText));
  const lines = [...checks.map(checkText), ...fromServer.filter((t) => !shown.has(t))];
  return (
    <>
      <EditorHead item={item} />
      <ColScroll underHead className="set-edit">
        <div className="set-ed" data-key={'prompt.' + id}>
          <Textarea
            ref={(el) => {
              if (el) target = { id, el };
            }}
            aria-label={copy.name}
            className="set-ed-area"
            value={text}
            fill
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
      </ColScroll>
      <PromptBar item={item} />
    </>
  );
}

/* ---------- 右栏：关于这一份 ---------- */

/** 变量的小标签：必需的缺了是红的，用上了是平常的；可选的一律淡一档（用没用上看前面的小点）。点一下在编辑框的光标处插入 */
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

/** 右栏：说明、变量（点了插到主栏编辑框的光标处）、来历 */
export function PromptAbout({ id }: { id: string }) {
  const p = usePrompts();
  const down = useLinkPhase() === 'down';
  const item = p.items.find((x) => x.id === id);
  if (!item) return null;
  const copy = copyOf(item);
  const text = textOf(p, id) ?? '';
  const used = usedVariables(text);
  const { required, optional } = item.variables;
  const insert = (v: string) => {
    if (!down && !p.saving[id]) insertVariable(id, v);
  };
  return (
    <DetailShell title={copy.name}>
      <p className="set-about-desc">{copy.use}</p>
      <SecBlock title="变量">
        {required.length + optional.length > 0 ? (
          <div className="set-vars">
            <div className="st-vars">
              {required.map((v) => (
                <VarTag
                  key={v}
                  name={v}
                  optional={false}
                  used={used.includes(v)}
                  onInsert={insert}
                />
              ))}
              {optional.map((v) => (
                <VarTag key={v} name={v} optional used={used.includes(v)} onInsert={insert} />
              ))}
            </div>
            <p className="set-about-foot">{variableHint(item.variables)}</p>
          </div>
        ) : (
          <p className="set-about-foot">此提示词无变量。</p>
        )}
      </SecBlock>
      <SecBlock title="来历">
        <Kv>
          <KvItem label="文件" mono>
            {item.file}
          </KvItem>
          <KvItem label="当前内容">{promptOrigin(item)}</KvItem>
        </Kv>
      </SecBlock>
    </DetailShell>
  );
}
