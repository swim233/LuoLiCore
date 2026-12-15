import { registerHooks } from 'node:module';

// 插件模块的解析钩子（ADR-0030；node 的 module.registerHooks，同步、在本线程里，排在 tsx 的钩子前面）：插件引的
// @luoli/plugin-api 是 tsconfig 的路径别名，tsc、vitest 认得，核心服务运行时（tsx）不认得。插件目录下的文件引它时，
// 照核心服务里写 ../plugin-api.js 的那个文件解析，和核心服务用的是同一个模块（ToolError 等的 instanceof 才对得上）

/** 一个裸模块名解析成什么：照 parentURL 那个文件里写 specifier 的解析 */
export type BareModule = { specifier: string; parentURL: string };

let installed: { roots: Set<string>; bare: Map<string, BareModule> } | undefined;

/**
 * 装上钩子（一个进程一次，再调只是加目录、加裸模块名）。roots：插件的根目录（file: 的 URL，结尾带 /），只管这些
 * 目录下的文件引的东西；bare：裸模块名的解析
 */
export function installPluginHooks({
  roots,
  bare,
}: {
  roots: readonly string[];
  bare: Readonly<Record<string, BareModule>>;
}): void {
  if (installed) {
    for (const root of roots) installed.roots.add(root);
    for (const [name, target] of Object.entries(bare)) installed.bare.set(name, target);
    return;
  }
  const state = { roots: new Set(roots), bare: new Map(Object.entries(bare)) };
  installed = state;
  const under = (url: string) => [...state.roots].some((root) => url.startsWith(root));
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL;
      const target = parent && under(parent) ? state.bare.get(specifier) : undefined;
      if (!target) return nextResolve(specifier, context);
      return nextResolve(target.specifier, { ...context, parentURL: target.parentURL });
    },
  });
}
