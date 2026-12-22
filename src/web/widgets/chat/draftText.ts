/* 发送要花时间（传图片、等核心服务收下），这期间用户还能改输入框。这里是文字的两条规矩：发出去以后框里剩什么、没发成时怎么放回。
   总的原则：宁可重复，不可丢 */

/** 发出去以后输入框里留下的字。sent 是按下发送时记下的那段（去掉了首尾空白），current 是框里此刻的字。
 *  记下的那段还完整地在开头或结尾时只去掉它和挨着的空白；中间被改过的，整个留着 */
export function textAfterSend(current: string, sent: string): string {
  if (current.trim() === sent) return '';
  // 只发了图片：框里的字都是之后打的
  if (!sent) return current;
  const head = current.trimStart();
  if (head.startsWith(sent)) return head.slice(sent.length).trimStart();
  const tail = current.trimEnd();
  if (tail.endsWith(sent)) return tail.slice(0, -sent.length).trimEnd();
  return current;
}

/** 没发成：原来那句放在前面，换一行接框里现在的字；只有一边有字时就是那一边 */
export function textAfterFailure(sent: string, current: string): string {
  if (!current.trim()) return sent;
  return sent ? `${sent}\n${current}` : current;
}
