/* 复制文字：优先用剪贴板接口，不行（不是安全上下文、没有权限）退回老办法（藏起来的 textarea 加 execCommand('copy')）。
   代码块的「复制」、资料卡里的复制钮共用。调用时才碰 DOM，加载时不碰；成功返回 true */
export async function copyText(s: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(s);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.append(ta);
    ta.select();
    let ok: boolean;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}
