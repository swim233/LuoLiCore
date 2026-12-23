// 群聊的一条记忆是不是关于某个人的（ADR-0042）：只看开头，宁可漏掉，不认错人。显示名是群里的人自己起的，会有人把它改成
// 「小林（uid 1001）」来冒充，所以先看 uid，名字只用来排除「说到一半才提到他」的句子

/** 写着的一个 uid：「uid」（前面不能紧挨着英文字母）后面跟数字，中间隔着什么符号都算，数字后面不能紧挨着英文字母 */
const uidPattern = /(?<![a-z])uid([^\p{L}\p{N}]*)(\p{Nd}+)(?![\p{Nd}a-z_])/giu;

/** 要认的那个人的 uid，和数字之间只能隔着空格、冒号 */
const plainGap = /^[\s:：]*$/;

/** 名字里有它们时，可能是一句话说到一半：句读、省略号、直引号 */
const sentenceMarks = /[，。；：、！？…,.;:!?"]/;

/** 成对的括号、引号：开的 → 关的。圆括号的全角、半角算同一种 */
const pairs = new Map(
  [
    ...['()', '（)', '[]', '［］', '{}', '｛｝', '<>', '＜＞', '【】', '〖〗', '〔〕'],
    ...['「」', '『』', '｢｣', '“”', '‘’', '《》', '〈〉'],
  ].map((pair) => [pair[0]!, pair[1]!]),
);

/** 不算字的：符号，和看不见的字符。后一种里有几个 Unicode 当成字母（如 U+3164），常用来起空白的名字 */
const symbol = /[^\p{L}\p{N}]|\p{Default_Ignorable_Code_Point}/u;

const closeOf = (char: string) => (char === '）' ? ')' : char);
const isRound = (char: string | undefined) => char === '（' || char === '(';

/**
 * content 是不是关于 userId 这个人的：第一个 uid 就是他的，前面只有他的名字，后面没有紧跟着另一个 uid。
 * names 是他现在的名称：名字里带句读、括号的人，只有前面的字正好是其中一个时才认
 */
export function aboutPerson(
  content: string,
  { userId, names }: { userId: string; names: readonly string[] },
): boolean {
  const [own, ...later] = [...content.matchAll(uidPattern)].map((match) => ({
    at: match.index,
    gap: match[1]!,
    id: match[2]!,
  }));
  if (own?.id !== userId || !plainGap.test(own.gap)) return false;
  const others = later.filter(({ id }) => id !== userId);

  // uid 之前开了还没有关的括号、引号
  const open = openBefore(content, own.at);
  const inner = open.at(-1);
  const bracketed = inner !== undefined && isRound(content[inner]);
  const name = content.slice(0, bracketed ? inner : own.at);
  // 名字前后都没有别的括号、引号：「小明（群主）说小林（uid …）」「有人自称「小林（uid …）」」不算
  const plain =
    open.length === (bracketed ? 1 : 0) && !/[(（)）]/.test(name) && !sentenceMarks.test(name);
  if (!plain && !names.some((known) => bare(known) === bare(name))) return false;

  // 不在括号里的多半是显示名里的字：她记的时候 uid 总在括号里
  if (!bracketed) return others.length === 0;
  // 同一对括号里、紧跟着的几对括号里（哪种括号都算，中间只隔着符号）有另一个 uid：那才是他的，前面的是显示名里写的
  let [start, end] = [inner, pairEnd(content, inner)];
  while (!others.some(({ at }) => at >= start && at < end)) {
    start = end;
    while (start < content.length && !pairs.has(content[start]!) && symbol.test(content[start]!)) {
      start++;
    }
    if (!pairs.has(content[start] ?? '')) return !others.some(({ at }) => at === start);
    end = pairEnd(content, start);
  }
  return false;
}

/** at 之前开了还没有关的括号、引号的位置，外面的在前。关的对不上时不管它（如表情 `:)`） */
function openBefore(text: string, at: number): number[] {
  const open: number[] = [];
  for (let i = 0; i < at; i++) {
    if (pairs.has(text[i]!)) open.push(i);
    else {
      const match = open.findLastIndex((from) => pairs.get(text[from]!) === closeOf(text[i]!));
      if (match !== -1) open.length = match;
    }
  }
  return open;
}

/** 从 start 开的那对括号关在哪里（之后的位置）；没有关时到末尾 */
function pairEnd(text: string, start: number): number {
  const close = pairs.get(text[start]!);
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (pairs.get(text[i]!) === close) depth++;
    else if (closeOf(text[i]!) === close && --depth === 0) return i + 1;
  }
  return text.length;
}

/** 比名字时去掉空白和看不见的字符：记忆存的时候整理过它们 */
const bare = (text: string) => text.replace(/[\s\p{Cf}]/gu, '');
