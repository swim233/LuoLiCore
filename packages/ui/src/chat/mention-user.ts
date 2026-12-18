/* 正文里能点的 @用户名（纯函数，不碰 DOM）：Telegram 的用户名是 5 到 32 位英文字母、数字、下划线。
   token 是 hlTokens 认出的一整个 @ 提及（含 @，如 `@xiaoming`）；prevChar 是它前面那一个字符（没有，在开头，是 undefined）。
   认的条件：
   - 整个 token 是 @ 加 5 到 32 位 [A-Za-z0-9_]（不分大小写）；中文的 @小明、夹了中文的、4 位的、33 位的都不认；
   - 前面不是字母、数字、下划线（邮箱 user@example.com 里的 @ 不认）。
   认的返回不带 @ 的用户名（原样，不改大小写），不认的返回 null。
   「提到助手」的（@洛璃、@唤醒词、@bot）由 Hl 另外排除，不在这里：这里不认识助手的名字。 */
const USERNAME = /^@([A-Za-z0-9_]{5,32})$/;
const WORD_CHAR = /[A-Za-z0-9_]/;

export function mentionUsername(token: string, prevChar?: string): string | null {
  const m = USERNAME.exec(token);
  if (!m) return null;
  if (prevChar !== undefined && WORD_CHAR.test(prevChar)) return null;
  return m[1]!;
}
