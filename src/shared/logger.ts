import { pino } from 'pino';

export { jsonEscapedForms } from '../core/index.js';

export const logFile = 'logs/luoli.log';

/**
 * 写 `logs/luoli.log` 的 JSON Lines 日志。写盘前用 redact 抹掉秘密（API key、bot token 等；给的是
 * 一份会变的秘密时，每行按它此刻记着的抹）；每行带上模型服务的主机名 host，取写这一行时的地址
 * （运行中换了地址就跟着变）。dest 是日志文件，测试里换成临时文件
 */
export function createLogger({
  baseURL,
  redact,
  dest = logFile,
}: {
  /** 模型服务此刻的地址 */
  baseURL: () => string;
  redact: (text: string) => string;
  dest?: string;
}) {
  // 地址没变时不重新解析
  let lastURL: string | undefined;
  let host = '';
  const hostOf = () => {
    const url = baseURL();
    if (url !== lastURL) {
      lastURL = url;
      host = URL.canParse(url) ? new URL(url).hostname : '';
    }
    return host;
  };
  return pino(
    {
      // 去掉默认的 hostname（本机名），免得与服务主机名 host 混淆
      base: { pid: process.pid },
      timestamp: pino.stdTimeFunctions.isoTime,
      mixin: () => ({ host: hostOf() }),
      hooks: {
        streamWrite: redact,
      },
    },
    pino.destination({ dest, sync: true, mkdir: true }),
  );
}
