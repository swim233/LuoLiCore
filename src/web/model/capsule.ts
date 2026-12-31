import { plainPreview } from '@luoli/ui/md';

/* 左上角「正在输出的那一句」的纯逻辑（画在 widgets/sessions/SayLine.tsx） */

const plainLines = new Map<string, string>();
function plainLine(line: string): string {
  let out = plainLines.get(line);
  if (out !== undefined) return out;
  /* 只有记号、后面的字还没到的行，和代码块的围栏 */
  if (/^\s*(```|~~~)|^\s*(#{1,6}|[-*>+])\s*$/.test(line)) out = '';
  else {
    out = plainPreview(line);
    /* 收尾的 ** 只到了一半：去掉这半个重来 */
    if (out.includes('*') && line.endsWith('*')) out = plainPreview(line.replace(/\*+$/, ''));
    /* 剩下的是还没写完的（或解析不出的）记号 */
    out = out
      .replace(/\[([^\]]*)\]\([^)]*$/, '$1')
      .replace(/\*\*|~~|`|\[(?=[^\]]*$)/g, '')
      .replace(/[*_]+$/, '');
  }
  if (plainLines.size > 2000) plainLines.clear();
  plainLines.set(line, out);
  return out;
}

/** 放出来的字怎么写成一行：换行并成一个空格；洛璃的回复不带 Markdown 的符号（和会话列表的预览一个去法） */
export function capsuleLine(released: string, kind: 'reply' | 'think'): string {
  const text = kind === 'reply' ? released.split('\n').map(plainLine).join('\n') : released;
  return text.replace(/\s+/g, ' ').trimStart();
}

/** 想的那一行后面已经在调用工具了：这一格清掉 */
export const calledTool = <T extends { kind: string }>(lines: T[], think: T) =>
  lines.slice(lines.indexOf(think) + 1).some((l) => l.kind === 'tool');
