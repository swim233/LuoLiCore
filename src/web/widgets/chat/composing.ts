/* 输入法组词中不能改输入框里的字：写回去的值带着拼音，组词被打断，拼音成了普通的字留在框里。
   这期间要改的先按先后记在草稿上，组完词对最终的文字套一遍。页面上同一时刻只有一处在组词，所以标记只有一个 */

export interface Editable {
  text: string;
  /** 组词中攒下、还没套上的改动 */
  edits?: ((text: string) => string)[];
}

let composing = false;
export function startComposing() {
  composing = true;
}

/** 改草稿里的字：组词中先记下，否则当场改 */
export function editText(d: Editable, edit: (text: string) => string) {
  if (composing) (d.edits ??= []).push(edit);
  else d.text = edit(d.text);
}

/** 组词结束（上屏、取消、失焦、输入框卸载）：把攒下的改动套上。返回有没有改过 */
export function endComposing(all: Iterable<Editable>): boolean {
  composing = false;
  let changed = false;
  for (const d of all) {
    if (!d.edits) continue;
    for (const edit of d.edits) d.text = edit(d.text);
    d.edits = undefined;
    changed = true;
  }
  return changed;
}

/** 把一份草稿的字搬到另一份后面，还没套上的改动跟着走 */
export function moveText(from: Editable, to: Editable) {
  to.text += from.text;
  from.text = '';
  if (from.edits) to.edits = [...(to.edits ?? []), ...from.edits];
  from.edits = undefined;
}
