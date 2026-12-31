/* 按住回车只算一次。按住不放时键盘会接着发回车，每一下都是一次点击、一次提交：框一关，焦点回到打开它的钮上，下一下又把它打开，焦点落在「确定」上的框还会自己确认。
   统一在这里拦：使用方启动时装一次 installRepeatGuard，各处的钮、菜单、下拉、表单都不用自己管。
   只放过两种，别的键都不管：
   - 在多行的框里按下、还在这个框里的，照常连续换行。按着回车打开的编辑框不算，不然一打开就多出一串空行；回车就发送、保存的框也不算（第一下的默认动作被用掉了，不是换行）；
   - 输入法组词中的 */
interface Press {
  key: string;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
}

const isMultiline = (at: EventTarget | null) => {
  const el = at as HTMLElement | null;
  return el?.tagName === 'TEXTAREA' || !!el?.isContentEditable;
};

/** 逐个问 keydown：这一下算不算 */
export function createRepeatGuard(): (e: Press) => boolean {
  /* 这一次按住的第一下。留着事件本身：默认动作有没有被用掉，要等它走完才知道 */
  let first: Press | null = null;
  return (e) => {
    if (e.key !== 'Enter' || e.isComposing) return true;
    if (e.repeat)
      return (
        !!first && !first.defaultPrevented && first.target === e.target && isMultiline(e.target)
      );
    first = e;
    return true;
  };
}

/** 装上，返回拆掉的函数。在 window 的捕获阶段拦，比谁都先收到 */
export function installRepeatGuard(): () => void {
  const counts = createRepeatGuard();
  const on = (e: KeyboardEvent) => {
    if (counts(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener('keydown', on, true);
  return () => window.removeEventListener('keydown', on, true);
}
