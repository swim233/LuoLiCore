import { useRef } from 'react';
import { Button } from '@luoli/ui/controls';
import { Input } from '@luoli/ui/forms';
import { addMemory, opKey, setAddDraft, useMemory } from '../../model/memory';
import type { MemoryList } from '../../model/memory';
import { checkMemory, checkText, fullText } from '../../model/memory-rules';

/** 最下面手写一条新的 */
export function MemoryAdd({
  convId,
  list,
  down,
  onAdded,
}: {
  convId: string;
  list: MemoryList;
  down: boolean;
  onAdded: () => void;
}) {
  const text = useMemory((s) => s.addDrafts[convId]) ?? '';
  const failure = useMemory((s) => s.errors[opKey(convId, 'add')]);
  const busy = useMemory((s) => !!s.busy[opKey(convId, 'add')]);
  const input = useRef<HTMLInputElement>(null);
  const { perConversation, maxChars } = list.limits;
  const full = list.memories.length >= perConversation;
  const typed = !!text.trim();
  const live = typed ? checkMemory(text, maxChars) : null;
  const bad = live ? checkText(live, maxChars) : null;
  const can = !full && typed && !bad && !busy;
  const submit = async () => {
    // 断线时回车照样往下走：数据层报「未保存：核心服务未响应」
    if (!can) return;
    const res = await addMemory(convId, text);
    if (!res?.ok) return;
    onAdded();
    input.current?.focus({ preventScroll: true });
  };
  const problem = bad ?? failure ?? null;
  return (
    <div className="rl-add">
      {problem && (
        <p className="rl-err" role="alert">
          {problem}
        </p>
      )}
      <Input
        ref={input}
        value={text}
        onValueChange={(v) => setAddDraft(convId, v)}
        disabled={full}
        readOnly={busy}
        invalid={!!problem}
        placeholder={full ? fullText(list.limits) : '手写一条新的记忆'}
        aria-label="新增记忆"
        trailing={
          typed && (
            <Button
              size="sm"
              variant="primary"
              aria-disabled={!can || down || undefined}
              onClick={() => {
                if (!down) void submit();
              }}
            >
              新增
            </Button>
          )
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
    </div>
  );
}
