import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context } from 'cordis';
import { ConfigSchemaError, declarationOf, type ConfigDeclaration } from './config-schema.js';

// 插件的模块（ADR-0030）：仓库的 plugins/、数据目录的 plugins/ 下一个插件一个目录，入口是目录里的 index.ts（或
// index.mts、index.js、index.mjs）。入口照 cordis 的写法静态导出 name、Config、inject、apply；这里导入它、认出这
// 几样、从 Config 推出插件的项，不跑 apply

/** 交给 cordis 的插件（对象的写法） */
export type PluginComponent = {
  name: string;
  Config?: unknown;
  inject?: readonly string[];
  apply: (ctx: Context, config: never) => unknown;
};

/** 导入好的一个插件模块 */
export type PluginModule = {
  name: string;
  component: PluginComponent;
  /** Config 推出的名称、简介、凭据和设置项 */
  declaration: ConfigDeclaration;
};

/** 入口文件的名字，照这个次序找 */
const entryNames = ['index.ts', 'index.mts', 'index.js', 'index.mjs'];

/** 插件目录里的入口文件；没有时 undefined */
export function findEntry(dir: string): string | undefined {
  for (const name of entryNames) {
    const path = join(dir, name);
    if (existsSync(path)) return path;
  }
  return undefined;
}

/** 插件根目录下的各个插件目录（有入口文件的，照目录名排；. 开头的不算）；根目录不存在时是空的 */
export function listPluginDirs(root: string): string[] {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  return names
    .filter((name) => !name.startsWith('.'))
    .sort()
    .map((name) => join(root, name))
    .filter((dir) => {
      try {
        return statSync(dir).isDirectory() && findEntry(dir) !== undefined;
      } catch {
        return false;
      }
    });
}

/** 导入模块的办法：默认是 import()；测试里可以换 */
export type Importer = (url: string) => Promise<Record<string, unknown>>;

export const defaultImporter: Importer = (url) => import(url) as Promise<Record<string, unknown>>;

/**
 * 导入一个插件的入口，认出 name、Config、inject、apply，从 Config 推出插件的项。出错（引不到、语法错、导出不对、
 * inject 了核心服务没有的、Config 推不出项）时给出一句原因，不抛。known：核心服务挂在 ctx 上的几样的名字。
 * version：数据目录的插件带版本号导入（?v=<版本>，换了版本号就重新求值，见 hooks.ts）
 */
export async function importPlugin(
  entry: string,
  {
    importer = defaultImporter,
    known,
    version,
  }: { importer?: Importer; known: readonly string[]; version?: number },
): Promise<{ ok: true; module: PluginModule } | { ok: false; error: string }> {
  let ns: Record<string, unknown>;
  try {
    const url = pathToFileURL(entry).href;
    ns = await importer(version === undefined ? url : `${url}?v=${version}`);
  } catch (error) {
    return { ok: false, error: `导入失败：${oneLine(error)}` };
  }
  if (typeof ns.name !== 'string') return { ok: false, error: '未导出 name' };
  if (typeof ns.apply !== 'function') return { ok: false, error: '未导出 apply' };
  if (ns.inject !== undefined) {
    if (!Array.isArray(ns.inject) || !ns.inject.every((item) => typeof item === 'string')) {
      return { ok: false, error: 'inject 须为字符串数组' };
    }
    const unknown = (ns.inject as string[]).filter((item) => !known.includes(item));
    if (unknown.length > 0) {
      return { ok: false, error: `inject 中的 ${unknown.join('、')} 不存在` };
    }
  }
  let declaration: ConfigDeclaration;
  try {
    declaration = declarationOf(ns.Config);
  } catch (error) {
    if (error instanceof ConfigSchemaError) return { ok: false, error: error.message };
    return { ok: false, error: oneLine(error) };
  }
  const component: PluginComponent = {
    name: ns.name,
    ...(ns.Config !== undefined ? { Config: ns.Config } : {}),
    ...(ns.inject !== undefined ? { inject: ns.inject as string[] } : {}),
    apply: ns.apply as PluginComponent['apply'],
  };
  return { ok: true, module: { name: ns.name, component, declaration } };
}

/** 错误的说明压成一行（最多 500 个字符） */
export function oneLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return [...text.replace(/\s+/g, ' ').trim()].slice(0, 500).join('');
}
