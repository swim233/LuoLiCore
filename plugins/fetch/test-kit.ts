import { Config, type FetchToolOptions } from './index.js';

// fetch 测试用的东西：本地 HTTP 服务（不访问外网）、照核心服务的接法装上插件、像核心那样调用工具是通用的那一半，
// 从插件测试的入口文件转出；下面是 fetch 自己的那一半（设置项换成造工具的参数、拆开结果）
export {
  caller,
  closeAll,
  ok,
  onClose,
  onlyLoopback,
  router,
  serve,
  status,
  toolError,
  trialPlugin,
  type Handler,
  type LogEntry,
  type TestServer,
} from '../../src/plugin-test-api.js';

/**
 * 插件的三项设置（ADR-0023）换成造工具的参数（插件的 apply 照 config 造工具，ADR-0030）：照 Config 校验，没给的项
 * 补上 Config 里的默认值（核心服务安装插件时 cordis 同样这样补）
 */
export function settingOptions(
  settings: Readonly<Record<string, boolean | number>> = {},
): Pick<FetchToolOptions, 'render' | 'jina' | 'maxChars'> {
  const config = Config.parse(settings);
  return {
    render: config.FETCH_RENDER,
    jina: config.FETCH_JINA,
    maxChars: config.FETCH_MAX_CHARS,
  };
}

/** 拆开 fetch 的结果：头部各行、`名称：值` 的表、`---` 之后的正文 */
export function parseOutput(output: string) {
  const at = output.indexOf('\n---\n');
  const header = (at === -1 ? output : output.slice(0, at)).split('\n');
  const fields = Object.fromEntries(
    header.map((line) => [line.slice(0, line.indexOf('：')), line.slice(line.indexOf('：') + 1)]),
  );
  return { header, fields, body: at === -1 ? undefined : output.slice(at + 5) };
}
