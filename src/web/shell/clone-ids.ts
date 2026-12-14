/* 复制层里的 id（纯函数，faceUtil.ts 的 cloneFace 用）：SVG 的渐变、蒙版、图案靠 id 被 url(#…)、href="#…" 引用。 */

/** 引用写法 url(#id)、url('#id')、url("#id") */
export const REF_URL = /url\(\s*(["']?)#([^)"'\s]+)\1\s*\)/g;
/** 复制层里留下的 id 的后缀，和真身的 id 区分开 */
export const CLONE_ID = '-mf';

/** 一个属性值里引用了哪些 id（url(#…) 和 href 的 #…） */
export function refsOf(name: string, value: string): string[] {
  const out = [...value.matchAll(REF_URL)].map((m) => m[2]);
  if ((name === 'href' || name === 'xlink:href') && value[0] === '#') out.push(value.slice(1));
  return out;
}

/** 属性值里引用了 ids 里的 id 的，改成引用它们带后缀的那一份；引用别处的（页面上别的东西）不动 */
export function renameRefs(name: string, value: string, ids: ReadonlySet<string>): string {
  if ((name === 'href' || name === 'xlink:href') && value[0] === '#')
    return ids.has(value.slice(1)) ? value + CLONE_ID : value;
  return value.replace(REF_URL, (m, q: string, id: string) =>
    ids.has(id) ? `url(${q}#${id}${CLONE_ID}${q})` : m,
  );
}
