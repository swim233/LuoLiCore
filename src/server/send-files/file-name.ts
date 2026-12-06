// 文件名（ADR-0024）：网址下载的从 Content-Disposition 或网址取，两个工具共用一套整理的规矩

/** 文件名最长多少个字（按码点数） */
export const maxNameLength = 100;

// 控制字符（C0、DEL、C1）和改变文字方向的格式字符（能把「gpj.exe」显示成「exe.jpg」那样）
const unwanted = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const edges = /^[\s.]+|[\s.]+$/gu;

/**
 * 整理文件名：去掉路径（最后一个 `/`、`\` 之前的部分）、控制字符、首尾的空白和点；最长 100 个字（按码点数，
 * 超出时保留扩展名、截前面的部分）。整理完是空的时为 undefined
 */
export function sanitizeFileName(raw: string): string | undefined {
  const name = raw
    .slice(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1)
    .replace(unwanted, '')
    .replace(edges, '');
  return name === '' ? undefined : fitLength(name);
}

/**
 * 文件名的扩展名（不带点，原样的大小写）：最后一个点之后的部分，点不在开头，照常见的写法是 1 到 16 个 ASCII 字母
 * 和数字、以字母开头。全是数字的（version-1.2 的「2」、分卷的 001）、以数字开头的、带别的字符的都算没有扩展名。
 * 没有时为 undefined
 */
export function extensionOf(name: string): string | undefined {
  const at = name.lastIndexOf('.');
  if (at <= 0) return undefined;
  const extension = name.slice(at + 1);
  return /^[a-z][a-z\d]{0,15}$/i.test(extension) ? extension : undefined;
}

/** 超过 100 个字时截短：有扩展名时保留扩展名，截掉前面的部分；截完去掉末尾的空白和点 */
function fitLength(name: string): string {
  const chars = [...name];
  if (chars.length <= maxNameLength) return name;
  const extension = extensionOf(name);
  if (extension !== undefined) {
    const kept = maxNameLength - [...extension].length - 1;
    const base = chars
      .slice(0, chars.length - [...extension].length - 1)
      .slice(0, kept)
      .join('')
      .replace(edges, '');
    if (base !== '') return `${base}.${extension}`;
  }
  return chars.slice(0, maxNameLength).join('').replace(edges, '');
}

/**
 * 换上扩展名：standard 是这种类型的标准扩展名，accepted 是算对得上的几个（小写）。文件名的扩展名对得上时原样；
 * 是 replaceable 里认得的别的扩展名时换掉（photo.png 认成 JPEG 时是 photo.jpg）；没有扩展名（version-1.2）、
 * 认不得的（report.final）时补上。没有文件名时是 file 加扩展名。结果仍照 100 个字截短
 */
export function withExtension(
  name: string | undefined,
  {
    standard,
    accepted,
    replaceable,
  }: {
    standard: string;
    accepted: ReadonlySet<string>;
    replaceable: (extension: string) => boolean;
  },
): string {
  if (name === undefined) return `file.${standard}`;
  const extension = extensionOf(name);
  if (extension !== undefined && accepted.has(extension.toLowerCase())) return name;
  const base =
    extension !== undefined && replaceable(extension.toLowerCase())
      ? name.slice(0, name.length - extension.length - 1)
      : name;
  return fitLength(`${base}.${standard}`);
}

/**
 * Content-Disposition 里的文件名，没整理过：`filename*`（RFC 5987/6266：`UTF-8''%E6%96%B9.pdf`，字符集只认
 * UTF-8 和 ISO-8859-1）优先，再是 `filename`。`filename` 里常见的两种不规范写法也认：直接写的 UTF-8 字节（收到时
 * 按 latin1 解成了乱码）、`%xx` 编码。都没有、解不开时为 undefined
 */
export function dispositionFileName(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const params = new Map<string, string>();
  // 第一段是 attachment、inline，没有等号，不会匹配
  const param = /;\s*([^\s=;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g;
  for (const [, key, value] of `;${header}`.matchAll(param)) {
    const name = key!.toLowerCase();
    if (!params.has(name)) params.set(name, value!.trim());
  }
  const extended = params.get('filename*');
  const decoded = extended === undefined ? undefined : decodeExtended(unquote(extended));
  if (decoded !== undefined && decoded.trim() !== '') return decoded;
  const plain = params.get('filename');
  if (plain === undefined) return undefined;
  const text = repairEncoding(unquote(plain));
  return text.trim() === '' ? undefined : text;
}

/** RFC 5987 的 `charset'language'%xx`；字符集不认识、解不开时为 undefined */
function decodeExtended(value: string): string | undefined {
  const match = /^([^']*)'[^']*'(.*)$/s.exec(value);
  if (!match) return undefined;
  const charset = match[1]!.toLowerCase();
  const bytes = percentBytes(match[2]!);
  if (bytes === undefined) return undefined;
  if (charset === 'utf-8') return utf8(bytes);
  if (charset === 'iso-8859-1' || charset === 'latin1')
    return Buffer.from(bytes).toString('latin1');
  return undefined;
}

/** 带引号的值去掉引号、反斜杠转义；不带引号的原样 */
function unquote(value: string): string {
  return value.startsWith('"') && value.endsWith('"') && value.length >= 2
    ? value.slice(1, -1).replace(/\\(.)/gs, '$1')
    : value;
}

/** `%xx` 换成字节，别的字符照 UTF-8 编码；`%` 后面不是两位十六进制时为 undefined */
function percentBytes(text: string): Uint8Array | undefined {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '%') {
      const hex = text.slice(i + 1, i + 3);
      if (!/^[0-9a-f]{2}$/i.test(hex)) return undefined;
      out.push(parseInt(hex, 16));
      i += 2;
    } else {
      const code = text.codePointAt(i)!;
      if (code > 0xffff) i++;
      out.push(...Buffer.from(String.fromCodePoint(code)));
    }
  }
  return Uint8Array.from(out);
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function utf8(bytes: Uint8Array): string | undefined {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * `filename` 的不规范写法：直接写的 UTF-8 字节收到时是按 latin1 解的（每个字节一个 0x80–0xFF 的字符），
 * 能按 UTF-8 解开就用解开的；带 `%xx`、整个按 UTF-8 解得开的照 `%xx` 解。都不是时原样
 */
function repairEncoding(text: string): string {
  if (/[\u0080-\u00ff]/.test(text) && !/[\u0100-\u{10ffff}]/u.test(text)) {
    const decoded = utf8(Buffer.from(text, 'latin1'));
    if (decoded !== undefined) return decoded;
  }
  if (/%[0-9a-f]{2}/i.test(text)) {
    const bytes = percentBytes(text);
    const decoded = bytes && utf8(bytes);
    if (decoded !== undefined) return decoded;
  }
  return text;
}

/** 网址路径的最后一段（`%xx` 解开，解不开时原样）；路径是 `/`、以 `/` 结尾、网址解析不了时为 undefined */
export function urlFileName(url: string): string | undefined {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return undefined;
  }
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  if (last === '') return undefined;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}
