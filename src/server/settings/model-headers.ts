import type { SettingProblem } from './definitions.js';

// 连模型时附加的请求头（模型来源的 headers，和 LUOLI_MODEL_HEADERS）：一项多行的密钥，每行一个「名称: 值」。这里是它的
// 写法：校验（解析设置时）、拆成请求头（建模型对象时）、要抹掉的秘密（记进秘密时）。值一律不进报错

/** 程序自己会带的请求头，不许写（不分大小写）：key 照旧填在 API key */
const reserved = new Set(['authorization', 'content-type', 'content-length', 'host']);

/** HTTP 的 token（RFC 9110）：请求头的名称只许这些字符 */
const token = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * 值只许可见的 ASCII 字符和空格（0x20–0x7E）。码点超过 0xFF 的 fetch 发不出去（请求时抛错，报错里还带着那个字的
 * 码点）；0x80–0xFF 的会按单字节发出去，服务端多半按 UTF-8 读成乱码，难查。RFC 9110 也建议请求头的值只用 US-ASCII
 */
const visibleAscii = /^[\x20-\x7e]*$/;

/**
 * 字面的 \n（反斜杠加 n）：.env 里没加引号、加了单引号时，node 不把它换成换行，几行就成了一行，后面的请求头悄悄没了
 */
const literalNewline = '\\n';

/**
 * 拆行：第一个冒号分开，两边去空白；空行跳过。line 是第几行（从 1 起，空行也算）。没有冒号的行名称、值都是空的
 */
function linesOf(text: string): Array<{ line: number; name: string; value: string }> {
  return text.split('\n').flatMap((raw, index) => {
    if (!raw.trim()) return [];
    const colon = raw.indexOf(':');
    if (colon < 0) return [{ line: index + 1, name: '', value: '' }];
    return [
      { line: index + 1, name: raw.slice(0, colon).trim(), value: raw.slice(colon + 1).trim() },
    ];
  });
}

/**
 * 原文开头的空行有几行（规整时整份去掉了首尾空白，报的行号要照输入里的实际行数，加上它）。original 是规整之前的
 */
export function leadingBlankLines(original: string | undefined): number {
  if (original === undefined) return 0;
  const lead = /^\s*/.exec(original.replace(/\r\n?/g, '\n'))![0];
  return lead.split('\n').length - 1;
}

/**
 * 校验（text 是规整过的：去掉首尾空白、换行是 \n；skipped 是规整时去掉的开头的空行数，见 leadingBlankLines）：照行的
 * 先后，第一处不合规的原因，行号照输入里的实际行；都合规时 undefined。换行以外的控制字符在这之前已经按多行的项查过。
 * 一行里先看写法（有冒号，名称是 HTTP 的 token，值不是空的），再看值里有没有字面的 \n、是不是都是可见的 ASCII，
 * 再看是不是程序自己会带的，再看和前面的重复没有（不分大小写）
 */
export function checkModelHeaders(text: string, skipped = 0): SettingProblem | undefined {
  const seen = new Set<string>();
  for (const { line: index, name, value } of linesOf(text)) {
    const line = index + skipped;
    if (!token.test(name) || !value) return { code: 'header-line', line };
    if (value.includes(literalNewline)) return { code: 'header-escape', line };
    if (!visibleAscii.test(value)) return { code: 'header-ascii', line };
    const key = name.toLowerCase();
    if (reserved.has(key)) return { code: 'header-reserved', header: name };
    if (seen.has(key)) return { code: 'header-duplicate', header: name };
    seen.add(key);
  }
  return undefined;
}

/**
 * 拆成请求头（名称 → 值）。text 是校验过的；未设置、拆出来一个都没有时 undefined。给了 without 时名称是它的那一行
 * （不分大小写）不要：会话请求头开着时由它带 X-Session-Id，同名的一行不发（见 runtime.ts 的 modelOptionsOf）
 */
export function modelHeadersOf(
  text: string | undefined,
  without?: string,
): Readonly<Record<string, string>> | undefined {
  if (text === undefined) return undefined;
  const skipped = without?.toLowerCase();
  const headers: Record<string, string> = {};
  for (const { name, value } of linesOf(text)) {
    if (name.toLowerCase() !== skipped) headers[name] = value;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

/**
 * 单独记进秘密的值最短几个字符。更短的（`1`、`true`、`beta` 这样的）不单独记：秘密是逐字替换的，记了 `1` 日志里
 * 所有的 1（时间、端口、状态码）都会抹成 ***，直到重启。整份文字照记。
 * 不用服务层抹凭据的门槛（minSecretChars，6）：那边只抹服务交出去的文字，这里的清单是全局的（日志、请求记录、
 * 发给面板的出错都照它逐字替换），短值误伤的面大得多，门槛高一点
 */
const minHeaderSecretChars = 8;

/**
 * 要记进秘密的：整份文字（原样的，和 \r\n、\r 换成 \n 的），加上每个请求头的值（不短于 minHeaderSecretChars 的）。
 * 不合规的也照拆得出的记（拆不开的行不记，整份文字照记）
 */
export function modelHeaderSecrets(text: string | undefined): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, '\n');
  const values = linesOf(normalized).flatMap(({ value }) =>
    [...value].length >= minHeaderSecretChars ? [value] : [],
  );
  return [...new Set([text, normalized, normalized.trim(), ...values])];
}
