/* 消息里的网址：哪些能点、点开是什么地址（linkHref）在 @luoli/markdown 里，和 Telegram 前端共用，这里转出。
   正文里自动认出的网址（chat/Hl.tsx）和 Markdown 里写的链接（chat/Markdown.tsx）都经过它。纯函数，不碰 DOM */
export { linkHref } from '@luoli/markdown';

/** 句子里的网址后面常常紧跟标点（「看这里 https://a.com/x。」「https://a.com/x, 然后…」）：把末尾的标点从网址里分出来。
    括号、中文标点不用管：Hl 认网址时本来就在它们前面停下 */
export function splitUrlTail(s: string): [url: string, tail: string] {
  const m = /[.,;:!?'"*_~\]}]+$/.exec(s);
  return m ? [s.slice(0, m.index), m[0]] : [s, ''];
}
