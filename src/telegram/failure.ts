/**
 * telegram.send_failed 的 error（发字、发送的状态、发文件三处共用）：最外面一层的类型与消息，加上底下各层的类别
 * （cause），看得出底下是哪一种：连接被对面关掉、重置、超时、响应不是 JSON、上传停住……
 *
 * - 底下的层沿着 cause 往下走，没有 cause 时看 originalError（适配器的 NetworkError 把原来的错误放在那里），
 *   从外到内，最多 causeDepth 层。
 * - 底下的每一层有字符串的 code 时带上（undici 的 UND_ERR_SOCKET、Node 的 ECONNRESET、适配器的 NETWORK_ERROR），
 *   有数字的 status 时带上（响应不是 JSON 时的 HTTP 状态码，见 adapter.ts 的 UnparsableResponseError）。
 *   最外面那一层照旧只有类型与消息。
 * - 列出来的最里面那一层另带 message：压成一行、先抹掉秘密再截到 causeMessageChars 个字符（先截再抹的话，
 *   截在 token 中间的半截日志那一层认不出来）。
 * 只取这几项，不把错误对象交给日志：底层的错误可能带着连接、请求的地址、请求体
 */
export type FailureDescription = {
  type?: string;
  message: string;
  cause?: FailureLayer[];
};

export type FailureLayer = {
  type: string;
  code?: string;
  status?: number;
  message?: string;
};

/** 底下最多列几层 */
export const causeDepth = 4;
/** 最里面那一层的 message 最多几个字符 */
export const causeMessageChars = 200;

export function describeFailure(
  error: unknown,
  redact: (text: string) => string = (text) => text,
): FailureDescription {
  if (!(error instanceof Error)) return { message: String(error) };
  const description: FailureDescription = { type: error.name, message: error.message };
  const layers: Array<{ layer: FailureLayer; message: string }> = [];
  let current: unknown = error;
  while (layers.length < causeDepth) {
    const next = below(current);
    if (next === undefined) break;
    layers.push(layerOf(next));
    current = next;
  }
  const innermost = layers.at(-1);
  if (!innermost) return description;
  innermost.layer.message = [...redact(oneLine(innermost.message))]
    .slice(0, causeMessageChars)
    .join('');
  return { ...description, cause: layers.map(({ layer }) => layer) };
}

/** 下一层：cause，没有时是 originalError */
function below(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  const { cause, originalError } = error as { cause?: unknown; originalError?: unknown };
  return cause ?? originalError ?? undefined;
}

function layerOf(value: unknown): { layer: FailureLayer; message: string } {
  if (typeof value !== 'object' || value === null) {
    return { layer: { type: typeof value }, message: String(value) };
  }
  const { name, message } = value as { name?: unknown; message?: unknown };
  return {
    layer: { type: typeof name === 'string' ? name : 'unknown', ...extras(value) },
    message: typeof message === 'string' ? message : '',
  };
}

function extras(value: object): { code?: string; status?: number } {
  const { code, status } = value as { code?: unknown; status?: unknown };
  return {
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof status === 'number' && Number.isFinite(status) ? { status } : {}),
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
