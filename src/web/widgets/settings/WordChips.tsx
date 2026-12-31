import { useRef, useState } from 'react';
import { Input } from '@luoli/ui/forms';
import { IconX } from '@luoli/ui/icons';
import { commit, useSettings, valueOf } from '../../model/settings';
import type { ValueItem } from '../../model/settings-rules';
import { passFocus } from './focus';
import type { FieldDef } from './schema';

/* 唤醒词：一个词一小块，点叉马上存；后面的框里打字，回车或离开时存，框一直在，能连着加 */

export function WordChips({
  f,
  item,
  disabled,
}: {
  f: FieldDef;
  item: ValueItem;
  disabled: boolean;
}) {
  const s = useSettings();
  const box = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const now = (valueOf(s, f.name) as string[] | undefined) ?? [];
  /* 去掉最后一个时存不进去：词还摆着，原因写在行里 */
  const words = now.length ? now : ((item.value as string[] | undefined) ?? []);
  const add = () => {
    const word = text.trim();
    setText('');
    if (word) void commit(f.name, [...words, word]);
  };
  const drop = (i: number, btn: HTMLElement) => {
    void commit(
      f.name,
      words.filter((_, k) => k !== i),
    );
    passFocus(btn, () => {
      const all = box.current?.querySelectorAll<HTMLElement>('button, input');
      return all?.[Math.min(i, all.length - 1)];
    });
  };
  return (
    <div className="set-words" ref={box}>
      {words.map((w, i) => (
        <span className="set-word" key={w}>
          {w}
          <button
            type="button"
            aria-label={`移除 ${w}`}
            disabled={disabled}
            onClick={(e) => drop(i, e.currentTarget)}
          >
            <IconX />
          </button>
        </span>
      ))}
      <Input
        size="sm"
        className="set-word-add"
        aria-label={`添加${f.label}`}
        placeholder="添加"
        value={text}
        disabled={disabled}
        spellCheck={false}
        onValueChange={setText}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') add();
          else if (e.key === 'Escape' && text) {
            e.stopPropagation();
            setText('');
          }
        }}
      />
    </div>
  );
}
