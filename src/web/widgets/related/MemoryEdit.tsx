import { useEffect, useRef } from 'react';
import { Button } from '@luoli/ui/controls';
import { Textarea } from '@luoli/ui/forms';
import type { Memory } from '../../../server/types';
import {
  listKey,
  opKey,
  setEditDraft,
  stopEdit,
  updateMemory,
  useMemory,
} from '../../model/memory';
import {
  charsText,
  checkMemory,
  checkText,
  DEFAULT_LIMITS,
  editorOf,
  labelOf,
  maxCharsOf,
  OUTDATED_NOTICE,
  sameContent,
} from '../../model/memory-rules';
import { actOf, focusBack, reveal } from './mem-dom';

/** 修改一条：回车保存、Shift+回车换行、Esc 放弃；失焦不保存也不放弃。字数按整理以后的算，超过上限不能保存、不截断输入 */
export function MemoryEdit({ convId, m, down }: { convId: string; m: Memory; down: boolean }) {
  const draft = useMemory((s) => s.editDrafts[convId]?.[m.ref]);
  const maxChars = useMemory((s) =>
    maxCharsOf(m, s.lists[listKey(s, convId)]?.limits ?? DEFAULT_LIMITS),
  );
  const failure = useMemory((s) => s.errors[opKey(convId, 'update', m.ref)]);
  const busy = useMemory((s) => !!s.busy[opKey(convId, 'update', m.ref)]);
  const { text, outdated } = editorOf(draft, m);
  const live = checkMemory(text, maxChars);
  const bad = live ? checkText(live, maxChars) : null;
  /* 框开了、打字长高了，它整个要看得见。框里的字换了、提醒出没了也可能是别处的改动引起的：人翻去别处看时不把列表拉回来 */
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => reveal(box.current), []);
  useEffect(() => reveal(box.current, true), [text, outdated]);
  const quit = () => {
    const back = focusBack(box.current);
    stopEdit(convId, m.ref, true);
    back(actOf(m.ref, 'edit'));
  };
  const save = async () => {
    // 断线时回车照样往下走：数据层报「未保存：核心服务未响应」
    if (busy || bad) return;
    if (sameContent(text, m)) return quit();
    const back = focusBack(box.current);
    const res = await updateMemory(convId, m.ref, text);
    if (res?.ok) back(actOf(m.ref, 'edit'));
  };
  const problem = bad ?? failure ?? null;
  return (
    <div
      className="rl-row rl-edit"
      role="listitem"
      data-ref={m.ref}
      aria-busy={busy || undefined}
      ref={box}
    >
      <Textarea
        autoFocus
        minRows={1}
        maxRows={8}
        value={text}
        invalid={!!problem}
        readOnly={busy || down}
        aria-label={`修改 ${labelOf(m)}`}
        onChange={(e) => {
          setEditDraft(convId, m.ref, e.target.value);
          // 下一帧才量，那时框已经照新的字长好了
          reveal(box.current);
        }}
        onFocus={(e) => {
          const t = e.currentTarget;
          t.setSelectionRange(t.value.length, t.value.length);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            quit();
          }
        }}
      />
      <div className="rl-edit-foot">
        <small className="rl-edit-id">{labelOf(m)}</small>
        <span className="rl-err" role="alert">
          {problem}
        </span>
        <span className="rl-cnt" data-over={live?.code === 'too-long' ? '' : undefined}>
          {charsText(text, maxChars)}
        </span>
        <Button size="sm" aria-disabled={busy || undefined} onClick={() => !busy && quit()}>
          放弃
        </Button>
        <Button
          size="sm"
          variant="primary"
          aria-disabled={!!bad || busy || down || undefined}
          onClick={() => {
            if (!down) void save();
          }}
        >
          保存
        </Button>
      </div>
      {outdated && (
        <p className="rl-err" role="alert">
          {OUTDATED_NOTICE}
        </p>
      )}
    </div>
  );
}
