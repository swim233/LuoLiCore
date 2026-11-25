/**
 * key 可能出现的几种形式：原文，以及逐层 JSON 转义后的形式。字段写进日志时转义一层；
 * 服务端在 message 或响应体里嵌 JSON 回显 key 时又多若干层。key 含 `"`、`\` 时
 * 每层都不同，这里取到三层：终端能覆盖嵌套三层，日志（多一层）覆盖嵌套两层。
 * 长的在前，免得短的先替换掉一部分。日志、终端与请求记录共用。
 */
export function jsonEscapedForms(key: string): string[] {
  const forms = [key];
  for (let depth = 1; depth <= 3; depth++) forms.unshift(JSON.stringify(forms[0]).slice(1, -1));
  return [...new Set(forms)];
}

/** 把文字里出现的秘密（API key、bot token 等，含 JSON 转义后的形式）都换成 `***` */
export function createRedactor(
  secrets: ReadonlyArray<string | undefined>,
): (text: string) => string {
  const forms = formsOf(secrets);
  return (text) => replaceForms(text, forms);
}

/**
 * 一份只增不减的秘密：运行中换了 API key 以后，新旧两把都要抹（ADR-0016）。
 * 用到它的地方每次都按此刻记着的全部来抹
 */
export type Secrets = {
  /** 记下一个秘密；空的、记过的不管 */
  add(secret: string | undefined): void;
  /** 把文字里出现的、此刻记着的秘密（含 JSON 转义后的形式）都换成 `***` */
  readonly redact: (text: string) => string;
};

export function createSecrets(initial: ReadonlyArray<string | undefined> = []): Secrets {
  const known = new Set<string>();
  let forms: string[] = [];
  const add = (secret: string | undefined) => {
    if (!secret || known.has(secret)) return;
    known.add(secret);
    forms = formsOf([...known]);
  };
  for (const secret of initial) add(secret);
  return { add, redact: (text) => replaceForms(text, forms) };
}

function formsOf(secrets: ReadonlyArray<string | undefined>): string[] {
  return (
    secrets
      .filter((secret): secret is string => Boolean(secret))
      .flatMap(jsonEscapedForms)
      // 长的在前：一个秘密是另一个的一部分时，先整段替换
      .sort((a, b) => b.length - a.length)
  );
}

function replaceForms(text: string, forms: readonly string[]): string {
  return forms.reduce((result, form) => result.replaceAll(form, '***'), text);
}
