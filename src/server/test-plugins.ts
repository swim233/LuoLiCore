import { fileURLToPath } from 'node:url';
import type { PluginDeclaration } from './plugin-host/declaration.js';
import { listPluginDirs } from './plugin-host/modules.js';
import { trialPlugins } from './plugin-host/trial.js';

// 测试里要仓库里那几个插件的声明（ADR-0030）：经真的宿主找到、全部装上，
// 取它们注册以后整理成的声明（照插件名排）。装的时候 PATH 是空的：抓取网页查本机的浏览器渲染时查不到，不跑本机的
// 程序

/** 仓库的 plugins/ */
const repoPluginsDir = fileURLToPath(new URL('../../plugins/', import.meta.url));

export async function repoPlugins(): Promise<PluginDeclaration[]> {
  const path = process.env.PATH;
  process.env.PATH = '';
  try {
    const trial = await trialPlugins({ dirs: listPluginDirs(repoPluginsDir) });
    return trial.plugins();
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
}
