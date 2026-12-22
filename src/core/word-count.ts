// 照模型的数法数「字」：它说的「字」像 Word 的字数，一个英文词、一个网址只算一个。照字符数时，结论里引的英文原句、网址
// 多了就差出两三倍，它一直以为没超，请它改短也压不下来。现在只用在 worker 的工作说明和结论（docs/behavior/worker.md）

/**
 * 各算一个字的：汉字，日文假名（含长音、半角的），韩文音节，中文和全角的标点（右单引号不算，英文的撇号也是它）
 */
const single = String.raw`\p{Script=Han}\u3040-\u30ff\u31f0-\u31ff\uac00-\ud7a3\u3001-\u303f\uff00-\uffef“”‘…—`;

/** 逐个算的一个字，或者连着的一串别的非空白字符（英文词、数字、网址） */
const pieces = new RegExp(`[${single}]|[^\\s${single}]+`, 'gu');

/** 连着的一串里几个字符算一个字，不足的算一个：很长的一串（如一大段没有空格的数据）不能只算一个 */
const runChars = 10;

/** 网址：到空白、中文标点、括住它的符号或者下一个网址为止；没有转义的汉字、假名、韩文也算在里面 */
const urls =
  /https?:\/\/(?:(?!https?:\/\/)[^\s，。；：、！？（）「」『』【】《》“”…<>"'`|)}\]])+/gu;

/** 一串算几个字 */
const wordsOf = (piece: string) => Math.ceil([...piece].length / runChars);

/** 一段文字有多少个字。空白不算 */
export function wordCount(text: string): number {
  return (text.match(pieces) ?? []).reduce((sum, piece) => sum + wordsOf(piece), 0);
}

/**
 * 前 max 个字（同 wordCount 的数法），去掉末尾的空白。放不下的一串整个不要，不从一个词、一个网址中间切开；只有一串自己
 * 就超过 max 时才从中间切
 */
export function firstWords(text: string, max: number): string {
  let end = 0;
  let used = 0;
  for (const match of text.matchAll(pieces)) {
    const [piece] = match;
    const words = wordsOf(piece);
    if (used + words > max) {
      if (words > max) {
        const kept = [...piece].slice(0, (max - used) * runChars).join('');
        end = match.index + kept.length;
      }
      break;
    }
    used += words;
    end = match.index + piece.length;
  }
  // 切在一个网址中间（网址里有汉字，或者一长串里有网址）时退到它前面；前面什么都没有时照切
  for (const { index, 0: url } of text.matchAll(urls)) {
    if (index < end && end < index + url.length) {
      const before = text.slice(0, index).trimEnd();
      if (before !== '') return before;
    }
  }
  return text.slice(0, end).trimEnd();
}
