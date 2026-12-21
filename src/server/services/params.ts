import type { ServiceEndpoint } from '../../plugin-api.js';
import { ServiceError } from './errors.js';

// 接口的路径和参数（ADR-0014）：路径参数怎么认、参数怎么检查、怎么拼成路径和查询串。服务层发请求、检查服务的
// 声明（测试用的参数，ADR-0023）都用它

/** 一个参数的值最多多少个字符 */
export const maxParamChars = 2000;

/** 参数名（路径参数、查询参数）：字母开头，字母、数字、下划线 */
export const paramRule = /^[A-Za-z][A-Za-z0-9_]*$/;
// 路径里不是参数的一段：URL 路径里不用转义的字符（不含 %），不能是 . 或 ..
const literalSegment = /^[A-Za-z0-9._~!$&'()*+,;=:@-]+$/;
const pathParam = /^\{([^{}]*)\}$/;

/** 路径里的参数名，按出现的先后；路径写法不对时为 undefined */
export function pathParams(path: string): string[] | undefined {
  if (!path.startsWith('/')) return undefined;
  const names: string[] = [];
  for (const segment of path.slice(1).split('/')) {
    const param = pathParam.exec(segment);
    if (param) {
      if (!paramRule.test(param[1]!)) return undefined;
      names.push(param[1]!);
    } else if (!literalSegment.test(segment) || segment === '.' || segment === '..') {
      return undefined;
    }
  }
  return names;
}

/**
 * 检查参数、拼出路径和查询串。参数的名字只能是这个接口的路径参数、查询参数；值只收字符串、有限的数字、
 * 布尔值；路径参数要给全。路径参数的值做 URL 编码，单独占一段，不能改变路径的层次（不能是空的、. 或 ..）。
 * 检查不过抛 ServiceError（params），这时不发请求
 */
export function buildPath(endpoint: ServiceEndpoint, params: unknown): string {
  const pathNames = pathParams(endpoint.path) ?? [];
  const allowed = [...pathNames.map((name) => `${name}（路径参数，必填）`), ...endpoint.query];
  const hint = `接口 ${endpoint.id} 可用的参数：${allowed.length > 0 ? allowed.join('、') : '没有'}`;
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new ServiceError('params', `参数须为对象。${hint}`);
  }
  const entries = Object.entries(params as Record<string, unknown>);
  const values = new Map<string, string>();
  for (const [name, value] of entries) {
    if (!pathNames.includes(name) && !endpoint.query.includes(name)) {
      throw new ServiceError('params', `不支持参数 ${name}。${hint}`);
    }
    if (
      typeof value !== 'string' &&
      typeof value !== 'boolean' &&
      !(typeof value === 'number' && Number.isFinite(value))
    ) {
      throw new ServiceError('params', `参数 ${name} 的值只能是字符串、数字或布尔值`);
    }
    const text = String(value);
    if ([...text].length > maxParamChars) {
      throw new ServiceError('params', `参数 ${name} 过长（最多 ${maxParamChars} 个字符）`);
    }
    values.set(name, text);
  }
  const missing = pathNames.filter((name) => !values.has(name));
  if (missing.length > 0) {
    throw new ServiceError('params', `缺少路径参数 ${missing.join('、')}。${hint}`);
  }
  const path = endpoint.path.replace(/\{([^{}]+)\}/g, (_match, name: string) => {
    const value = values.get(name)!;
    if (value === '' || value === '.' || value === '..') {
      throw new ServiceError('params', `路径参数 ${name} 不能为空，也不能是 . 或 ..`);
    }
    return encodeURIComponent(value);
  });
  const query = new URLSearchParams(
    entries
      .filter(([name]) => endpoint.query.includes(name))
      .map(([name]): [string, string] => [name, values.get(name)!]),
  ).toString();
  return query ? `${path}?${query}` : path;
}
