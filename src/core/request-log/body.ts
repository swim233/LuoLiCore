import { createHash } from 'node:crypto';
import { imageMediaTypeOf, imageUrlOf, type FileStore } from '../files.js';

// 请求体怎么拆开存、怎么拼回（ADR-0008）。
//
// 请求体是紧凑的 JSON 对象（与 JSON.stringify 的结果一字不差，provider 发出的就是这样）时拆开：
// `messages` 数组的每一项、整个 `tools` 数组各存一份内容（键为内容的 SHA-256），请求体里
// `messages` 换成哈希的数组，`tools` 换成只含一个哈希的数组；其余字段原样留着。拼回时把哈希换回
// 内容，JSON.stringify 的结果与原来的请求体相同：对象字段的顺序随 JSON.parse 保留，换掉的只是
// 两个已有字段的值。
//
// 拆开的请求体里，`messages`、`tools` 是数组当且仅当它们被换成了哈希：原来是数组的一定会换，
// 原来不是数组的照原样留着、仍不是数组。所以只看拆开的请求体就知道哪些要换回。
//
// 不是 JSON、不是对象、或不是紧凑格式（多了空格、数字写法不同……）的请求体原样存整个字符串：
// 拆开再拼回会变样（不留数据的图片照样换成标记）。

/**
 * 按文件 id 引用的一张图（Files API，见 file-refs.ts）：文件存储的地址（图片支持的格式才有）、媒体类型、字节数。请求
 * 记录里文件 id 换回地址（见 splitBody）
 */
export type FileRefImage = { url?: string; mediaType: string; bytes: number };

/** 拆开后的请求体（format 为 'raw' 时就是原来的请求体）与它引用的内容（哈希 → 内容） */
export type SplitBody = {
  format: 'raw' | 'split';
  body: string;
  contents: Map<string, string>;
};

const fileScheme = 'luoli-file:';

/**
 * 拆开请求体。消息里 `image_url.url` 位置的 base64 图片，文件存储里有同一张图时换成它的
 * `luoli-file:` 地址；文件存储里没有、而它是不留数据的图片（unsaved 里有它的内容的 SHA-256，如工具结果里
 * 只在这一次回复交给模型的图片）时换成不含图片数据的标记（见 unsavedImageMarker），再算内容的哈希。
 * 按文件 id 引用的图（`{"type":"file","file_id":…}`，fileRefs 里有这个 id）：文件 id 换成文件存储的地址，文件存储里
 * 没有时换成不含图片数据的标记（文件 id 过期以后也取不回图）；fileRefs 里没有的 id 照旧
 */
export async function splitBody(
  body: string,
  files: FileStore,
  unsaved: ReadonlySet<string> = new Set(),
  fileRefs: ReadonlyMap<string, FileRefImage> = new Map(),
): Promise<SplitBody> {
  const parsed = parseCompactObject(body);
  if (!parsed) {
    // 原样存的请求体里，不留数据的图片同样换成标记（provider 发的总是紧凑的 JSON，这里只是兜底）
    const kept = unsaved.size > 0 ? maskRawImages(body, unsaved) : body;
    return { format: 'raw', body: kept, contents: new Map() };
  }

  const contents = new Map<string, string>();
  const store = (value: unknown): string => {
    const content = JSON.stringify(value);
    const hash = sha256(content);
    contents.set(hash, content);
    return hash;
  };

  const skeleton: Record<string, unknown> = { ...parsed };
  if (Array.isArray(parsed.messages)) {
    const hashes: string[] = [];
    for (const message of parsed.messages) {
      await replaceImages(message, files, unsaved);
      if (fileRefs.size > 0) await replaceFileRefs(message, files, fileRefs);
      hashes.push(store(message));
    }
    skeleton.messages = hashes;
  }
  if (Array.isArray(parsed.tools)) skeleton.tools = [store(parsed.tools)];
  return { format: 'split', body: JSON.stringify(skeleton), contents };
}

/** 拼回 splitBody 拆开的请求体（对象）。content 按哈希取内容 */
export function joinBody(
  skeleton: string,
  content: (hash: string) => string,
): Record<string, unknown> {
  const body = JSON.parse(skeleton) as Record<string, unknown>;
  if (Array.isArray(body.messages)) {
    body.messages = body.messages.map((hash: string) => JSON.parse(content(hash)));
  }
  if (Array.isArray(body.tools)) body.tools = JSON.parse(content(body.tools[0] as string));
  return body;
}

/**
 * 把拼回的请求体里 `image_url.url` 位置的 `luoli-file:` 地址换回 data URL（就地修改）。按文件 id 引用、记录时换成
 * 地址的图（`{"type":"file","file_id":"luoli-file:…"}`）换成 base64 的 `image_url` 部件：文件 id 可能早已过期，换成
 * 关着 Files API 时的写法，请求体照样能重放。read 读文件；读不到的照旧是地址，返回这些地址（去重，按出现的顺序）
 */
export async function embedImages(
  body: Record<string, unknown>,
  read: (url: string) => Promise<string | undefined>,
): Promise<string[]> {
  const missing = new Set<string>();
  if (!Array.isArray(body.messages)) return [];
  for (const message of body.messages) {
    for (const holder of imageHolders(message)) {
      if (!holder.url.startsWith(fileScheme)) continue;
      const dataUrl = await read(holder.url);
      if (dataUrl === undefined) missing.add(holder.url);
      else holder.url = dataUrl;
    }
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    const content = message.content as unknown[];
    for (const [index, part] of content.entries()) {
      const url = fileRefOf(part);
      if (url === undefined || !url.startsWith(fileScheme)) continue;
      const dataUrl = await read(url);
      if (dataUrl === undefined) missing.add(url);
      else content[index] = { type: 'image_url', image_url: { url: dataUrl } };
    }
  }
  return [...missing];
}

/** 按文件 id 引用的部件（`{"type":"file","file_id":…}`）的文件 id；别的部件为 undefined */
function fileRefOf(part: unknown): string | undefined {
  return isObject(part) && part.type === 'file' && typeof part.file_id === 'string'
    ? part.file_id
    : undefined;
}

/** 消息里按文件 id 引用的图：fileRefs 里有的 id 换成文件存储的地址，文件存储里没有时换成标记（就地修改） */
async function replaceFileRefs(
  message: unknown,
  files: FileStore,
  fileRefs: ReadonlyMap<string, FileRefImage>,
): Promise<void> {
  if (!isObject(message) || !Array.isArray(message.content)) return;
  for (const part of message.content as unknown[]) {
    const id = fileRefOf(part);
    const image = id === undefined ? undefined : fileRefs.get(id);
    if (!image) continue;
    (part as { file_id: string }).file_id =
      image.url !== undefined && (await files.has(image.url))
        ? image.url
        : `${unsavedImageScheme}${image.mediaType};${image.bytes}`;
  }
}

/** 文件存储里的一张图换成 data URL；读不到、不是文件存储的地址时返回 undefined */
export async function fileToDataUrl(url: string, files: FileStore): Promise<string | undefined> {
  const mediaType = imageMediaTypeOf(url);
  if (mediaType === undefined) return undefined;
  const data = await files.read(url);
  return data && `data:${mediaType};base64,${Buffer.from(data).toString('base64')}`;
}

/** 内容的哈希：UTF-8 的 SHA-256，十六进制 */
function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

/** 紧凑 JSON 对象解析成对象；不是 JSON、不是对象、或不是紧凑格式时返回 undefined */
function parseCompactObject(body: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  return JSON.stringify(parsed) === body ? (parsed as Record<string, unknown>) : undefined;
}

/** 消息的内容数组里，`image_url` 是带字符串 `url` 的对象的那些 `image_url` */
function imageHolders(message: unknown): Array<{ url: string }> {
  if (!isObject(message) || !Array.isArray(message.content)) return [];
  const holders: Array<{ url: string }> = [];
  for (const part of message.content) {
    if (!isObject(part)) continue;
    const imageUrl = part.image_url;
    if (isObject(imageUrl) && typeof imageUrl.url === 'string') {
      holders.push(imageUrl as { url: string });
    }
  }
  return holders;
}

/**
 * 消息里的 base64 图片换成文件存储的地址（就地修改）；文件存储里没有、内容的 SHA-256 在 unsaved 里的换成
 * 不含图片数据的标记。见 storedImageUrl
 */
async function replaceImages(
  message: unknown,
  files: FileStore,
  unsaved: ReadonlySet<string>,
): Promise<void> {
  for (const holder of imageHolders(message)) {
    const url =
      (await storedImageUrl(holder.url, files)) ??
      (unsaved.size > 0 ? unsavedImageMarker(holder.url, unsaved) : undefined);
    if (url !== undefined) holder.url = url;
  }
}

/** base64 的 data URL 拆成媒体类型与数据；不是这种写法时为 undefined */
function parseDataUrl(
  value: string,
): { mediaType: string; base64: string; data: Buffer } | undefined {
  const marker = ';base64,';
  if (!value.startsWith('data:')) return undefined;
  const at = value.indexOf(marker);
  if (at < 0) return undefined;
  const base64 = value.slice(at + marker.length);
  return {
    mediaType: value.slice('data:'.length, at),
    base64,
    data: Buffer.from(base64, 'base64'),
  };
}

/**
 * `data:<媒体类型>;base64,<数据>` 指向的图片在文件存储里时，返回它的地址。媒体类型不支持、
 * 解码失败、文件存储里没有，或 base64 不是标准写法（换回时拼不出一样的字符串）时返回 undefined
 */
async function storedImageUrl(value: string, files: FileStore): Promise<string | undefined> {
  const parsed = parseDataUrl(value);
  if (!parsed) return undefined;
  const { mediaType, base64, data } = parsed;
  // Buffer.from 会跳过不认识的字符、容忍缺少的补齐；换回时按标准写法编码，必须一字不差
  if (data.toString('base64') !== base64) return undefined;
  const url = imageUrlOf({ data, mediaType });
  // 地址按扩展名换回媒体类型：一种扩展名只对应一种媒体类型，换回的 data URL 与原来相同
  if (url === undefined || imageMediaTypeOf(url) !== mediaType) return undefined;
  return (await files.has(url)) ? url : undefined;
}

/** 不留数据的图片在请求记录里的标记的开头，如 `luoli-unsaved:image/png;52341`（媒体类型；字节数） */
const unsavedImageScheme = 'luoli-unsaved:';

/**
 * base64 的 data URL 指向的图片内容的 SHA-256 在 unsaved 里时，返回不含图片数据的标记：媒体类型和字节数。
 * 导出时拼不回原图（Telegram 会话里她发出的文件不在本地留一份）。不是这种写法、不在 unsaved 里时为 undefined
 */
function unsavedImageMarker(value: string, unsaved: ReadonlySet<string>): string | undefined {
  const parsed = parseDataUrl(value);
  if (!parsed) return undefined;
  const digest = createHash('sha256').update(parsed.data).digest('hex');
  return unsaved.has(digest)
    ? `${unsavedImageScheme}${parsed.mediaType};${parsed.data.length}`
    : undefined;
}

// 原样的请求体里的 base64 data URL；斜杠可能被转义成「\/」（别的 JSON 写法）。数据部分按段匹配（一段字母、数字、
// `+`、`/`，或者一个「\/」），不按字：按字的分组在几百万个字符的图上会让正则的回溯栈溢出
const rawDataUrl = /data:[\w.+-]+\\?\/[\w.+-]+;base64,(?:[A-Za-z0-9+/]+|\\\/)+={0,2}/g;

/** 原样的请求体：内容的 SHA-256 在 unsaved 里的 data URL 换成不含图片数据的标记，别的不动 */
function maskRawImages(body: string, unsaved: ReadonlySet<string>): string {
  return body.replace(
    rawDataUrl,
    (match) => unsavedImageMarker(match.replaceAll('\\/', '/'), unsaved) ?? match,
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
