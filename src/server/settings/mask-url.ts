// 地址里的凭据（ADR-0034）：模型的接口地址、Bot API 地址这样的值，可能把用户名、密码或者查询参数里的 key 写在
// 地址里（https://user:pass@host、?api-key=…、?sk-…）。读设置的接口只给抹过的样子（maskUrl）；这几样另记进抹
// 密钥的那一份（urlSecretsOf），出错文字、日志里出现时也抹掉：Node 的 fetch 不收带用户名、密码的地址，抛的错里
// 就是整段原地址

/** 抹掉的部分换成它 */
export const maskMark = '***';

/** 地址里的单个值（用户名、密码、查询值）至少这么长才单独记进秘密：短的会把日志里不相干的字都抹掉 */
export const minUrlSecretChars = 8;

/** 查询串拆成一项一项：名字、值；没有 = 的整项当成值（?sk-xxx 这样写的 key），name 是 undefined */
function queryPairs(search: string): Array<{ name: string | undefined; value: string }> {
  if (search.length <= 1) return [];
  return search
    .slice(1)
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      return eq < 0
        ? { name: undefined, value: pair }
        : { name: pair.slice(0, eq), value: pair.slice(eq + 1) };
    });
}

/**
 * 抹掉地址里的凭据：用户名、密码换成 ***，查询参数的每个值换成 ***（参数名留着；没有 = 的整项当成值，也换成
 * ***；空的值照原样）。不是合法地址的、没有可抹的照原样返回（不经 URL 规整，写法不变）
 */
export function maskUrl(value: string): string {
  if (!URL.canParse(value)) return value;
  const url = new URL(value);
  let masked = false;
  if (url.username !== '') {
    url.username = maskMark;
    masked = true;
  }
  if (url.password !== '') {
    url.password = maskMark;
    masked = true;
  }
  const pairs = queryPairs(url.search);
  if (pairs.some((pair) => pair.value !== '')) {
    url.search = pairs
      .map(({ name, value: item }) => {
        const shown = item === '' ? '' : maskMark;
        return name === undefined ? shown : `${name}=${shown}`;
      })
      .join('&');
    masked = true;
  }
  return masked ? url.href : value;
}

/**
 * 地址里有没有写成 *** 的用户名、密码、查询值（像是照着抹过的样子改的）。不是合法地址的不算
 */
export function hasMaskMark(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username === maskMark || url.password === maskMark) return true;
  return queryPairs(url.search).some((pair) => pair.value === maskMark);
}

/** 百分号编码的解开；解不开（写法不对）时 undefined */
function decoded(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

/**
 * 一个地址要记进秘密的：有可抹的（见 maskUrl）时，整段原地址（连同 URL 规整以后的写法），加上用户名、密码、每个
 * 查询值（原样的和解开编码的），单个值短于 minUrlSecretChars 的不单独记。没有可抹的、不是合法地址的不记：整段
 * 地址本身不是秘密，记了只会把日志、出错文字里的地址抹掉
 */
export function urlSecretsOf(raw: string | undefined): string[] {
  if (!raw || !URL.canParse(raw) || maskUrl(raw) === raw) return [];
  const url = new URL(raw);
  const parts = [url.username, url.password, ...queryPairs(url.search).map((pair) => pair.value)]
    .flatMap((part) => [part, decoded(part)])
    .filter((part): part is string => part !== undefined && part.length >= minUrlSecretChars);
  return [...new Set([raw, url.href, ...parts])];
}
