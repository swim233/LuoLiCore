// 检索表的全文索引怎么切字、一个词怎么交给全文索引缩小范围（search.db，见 search-db.ts）。
//
// 中文、日文假名、韩文（下面叫「汉字类」）在 JS 里切：连续的一串切成相邻两字一组（「女朋友」→「女朋 朋友」，只有一个
// 字的串就是那一个字），每串前后加空格；其余原样交给 FTS5 的 unicode61（英文、数字按整词，不分大小写）。不用分词库：
// 分错了就查不到。
//
// 查找的含义只有一个：文字里出现这个词（子串），拉丁字母不分大小写（只折 A–Z）。全文索引只用来缩小范围：从词里取出
// 「出现这个词的消息一定满足」的几个条件交给 FTS5（见 matchQueryOf），查出来的再逐条核对原文；取不出条件的词
// （单个汉字、英文单词、单词的中间一段……）直接在这个会话里逐条比对原文。所以结果总是和逐条暴力比对一样。
//
// 改了这里的切法，search.db 的表结构版本要跟着加一（见 search-db.ts）：已有的索引是按旧切法建的，删除时对不上

/**
 * 汉字类的字：汉字、平假名、片假名、谚文（按 Script_Extensions，所以「ー」「々」也算），只要字母和数字（部首、标点
 * 不算）。这些字 unicode61 都当作词里的字、原样保留（实测逐个核过），所以切出的两字一组就是 FTS5 里的一个词
 */
const cjkClass = String.raw`[[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}]&&[\p{L}\p{N}]]`;
const cjkRuns = new RegExp(`${cjkClass}+`, 'gv');
const cjkChar = new RegExp(`^${cjkClass}$`, 'v');

/** 一串汉字类的字（按码点）切成相邻两字一组；只有一个字时就是它 */
function pairsOf(chars: readonly string[]): string[] {
  if (chars.length === 1) return [chars[0]!];
  const pairs: string[] = [];
  for (let i = 0; i + 1 < chars.length; i++) pairs.push(chars[i]! + chars[i + 1]!);
  return pairs;
}

/** 交给全文索引的那份字：汉字类的每一串换成两字一组、前后加空格，其余原样 */
export function termsOf(text: string): string {
  return text.replace(cjkRuns, (run) => ` ${pairsOf([...run]).join(' ')} `);
}

/** 拉丁字母不分大小写：只把 A–Z 换成小写（和 SQLite 自带的 lower() 一样，别的字不动） */
export function foldCase(text: string): string {
  return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

type CharKind =
  /** 汉字类的字 */
  | 'cjk'
  /** ASCII 的字母、数字：unicode61 里词的字 */
  | 'alnum'
  /** ASCII 的其余字符：unicode61 里一定是分隔 */
  | 'separator'
  /** 别的字（表情、带附加符号的字母、全角字……）：unicode61 当不当它是词的一部分说不准 */
  | 'other';

function kindOf(char: string): CharKind {
  if (/^[0-9A-Za-z]$/.test(char)) return 'alnum';
  if (char.length === 1 && char.charCodeAt(0) < 0x80) return 'separator';
  return cjkChar.test(char) ? 'cjk' : 'other';
}

/**
 * 一个词（已经 foldCase 过）交给 FTS5 的查询：出现这个词的消息一定满足它，可能多出别的消息（调用方逐条核对原文）。
 * 取不出这样的条件时为 undefined（调用方逐条比对）。几个条件用 AND 连起来：
 * - 两个字以上的一串汉字类的字：它的两字一组按短语查。原文里这一串一定落在同一串汉字类的字里，两字一组都挨着
 * - 一串 ASCII 字母、数字（至少两个）前面紧挨着分隔（ASCII 的标点、空白，或汉字类的字：切的时候前后加了空格）：
 *   原文里这个词从这里开始。后面也紧挨着分隔时就是整个词，不然（在词的末尾、后面是别的字）按前缀查
 * 一个字的词、开头一串字母（可能是原文里某个词的后半截）不出条件
 */
export function matchQueryOf(word: string): string | undefined {
  const chars = [...word];
  const kinds = chars.map(kindOf);
  const bounded = (index: number) =>
    index >= 0 && index < chars.length && (kinds[index] === 'separator' || kinds[index] === 'cjk');
  const conditions: string[] = [];
  for (let start = 0; start < chars.length;) {
    const kind = kinds[start];
    let end = start + 1;
    while (end < chars.length && kinds[end] === kind) end++;
    const run = chars.slice(start, end);
    if (kind === 'cjk' && run.length >= 2) {
      conditions.push(`"${pairsOf(run).join(' ')}"`);
    } else if (kind === 'alnum' && run.length >= 2 && bounded(start - 1)) {
      conditions.push(bounded(end) ? `"${run.join('')}"` : `"${run.join('')}"*`);
    }
    start = end;
  }
  return conditions.length > 0 ? conditions.join(' AND ') : undefined;
}
