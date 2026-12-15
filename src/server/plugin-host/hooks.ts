import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// 插件模块的解析钩子（ADR-0030；node 的 module.registerHooks，同步、在本线程里，排在 tsx 的钩子前面）。只管插件
// 根目录（仓库的 plugins/、数据目录的 plugins/）下的文件引的东西，管两件事：
// - 裸模块名：插件引的 @luoli/plugin-api（tsconfig 的路径别名，tsc、vitest 认得，tsx 运行时不认得）、zod、cordis
//   照核心服务自己那一份解析（数据目录在仓库外面时引不到仓库的 node_modules）。和核心服务是同一个模块，ToolError 等
//   的 instanceof、cordis 的 Context 才对得上
// - 重新加载：插件的入口带着 ?v=<版本> 导入时，它在插件根目录里引的文件也带上同一个版本，整个插件目录重新求值
//   （ESM 的模块缓存清不掉，旧的版本留在内存里，重启才清）

/** 一个裸模块名解析成什么：照 parentURL 那个文件里写 specifier 的解析 */
export type BareModule = { specifier: string; parentURL: string };

let installed: { roots: Set<string>; bare: Map<string, BareModule> } | undefined;

/**
 * 一个根目录记成哪几个 URL（file:，结尾带 /）：给的路径和解析过符号链接的真实路径。node 导入时用的是真实路径，
 * 插件文件的地址照真实路径算；只记给的路径时，数据目录经符号链接接过来就认不出是插件的文件
 */
function rootUrls(dir: string): string[] {
  const urlOf = (path: string) => pathToFileURL(`${path.replace(/[\\/]+$/, '')}/`).href;
  const urls = [urlOf(dir)];
  try {
    urls.push(urlOf(realpathSync(dir)));
  } catch {
    // 还不存在：只记给的路径
  }
  return [...new Set(urls)];
}

/**
 * 装上钩子（一个进程一次，再调只是加目录、加裸模块名）。roots：插件的根目录（路径），只管这些目录下的文件引的
 * 东西；bare：裸模块名的解析
 */
export function installPluginHooks({
  roots,
  bare,
}: {
  roots: readonly string[];
  bare: Readonly<Record<string, BareModule>>;
}): void {
  const urls = roots.flatMap(rootUrls);
  if (installed) {
    for (const url of urls) installed.roots.add(url);
    for (const [name, target] of Object.entries(bare)) installed.bare.set(name, target);
    return;
  }
  const state = { roots: new Set(urls), bare: new Map(Object.entries(bare)) };
  installed = state;
  const under = (url: string) => [...state.roots].some((root) => url.startsWith(root));
  /** 裸模块名（含 zod/v4 这样的子路径：接到的也是裸模块名时）解析成什么 */
  const bareOf = (specifier: string): BareModule | undefined => {
    const exact = state.bare.get(specifier);
    if (exact) return exact;
    for (const [name, target] of state.bare) {
      if (specifier.startsWith(`${name}/`) && !target.specifier.startsWith('.')) {
        return { ...target, specifier: target.specifier + specifier.slice(name.length) };
      }
    }
    return undefined;
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL;
      if (!parent || !under(parent)) return nextResolve(specifier, context);
      const target = bareOf(specifier);
      if (target) {
        return nextResolve(target.specifier, { ...context, parentURL: target.parentURL });
      }
      const result = nextResolve(specifier, context);
      const version = new URL(parent).searchParams.get('v');
      if (version && under(result.url) && !result.url.includes('?')) {
        return { ...result, url: `${result.url}?v=${version}` };
      }
      return result;
    },
  });
}

/**
 * 数据目录的插件根目录：没有时建一个，放一份写着 "type": "module" 的 package.json（已有时不动）。数据目录在仓库
 * 外面时没有它，tsx 会把插件的 .ts 当 CommonJS 编译，require 走不到上面的钩子，引不到 zod 等
 */
export function prepareDataPluginsDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, 'package.json');
  if (!existsSync(manifest)) writeFileSync(manifest, '{ "type": "module", "private": true }\n');
}
