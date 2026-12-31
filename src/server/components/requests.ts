import { followRequestLog, openRequestLogging, type RequestLogging } from '../request-log.js';
import { defineComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    /** 别的组件用不到：发给模型的请求经口子 modelFetch 记下。测试里要关掉它再读数据库 */
    requests: RequestLogging;
  }
}

/**
 * 请求记录（见 ../request-log.ts）：每次发给模型的请求原样记下（ADR-0008），运行中跟着设置开、关、改保留天数。无法打开时照启动
 * 失败处理，跟着设置的那一步也不登记：登记了的话，每次改设置都会再试着打开，别的设置也跟着存不进去。
 *
 * start 里没有要等的，底座交出文件存储以后马上就启动好；最早的模型请求（合并记忆以后的整理、补写图片描述）在占住端口以后，不会
 * 漏记。改成要等的时，等它的时候发出的请求不会记下。
 *
 * send 是真正发出请求的，测试里换成假的模型服务
 */
export const requestsVia = (send?: typeof globalThis.fetch) =>
  defineComponent({
    name: 'requests',
    title: '请求记录',
    affects: '本次运行不保存发送给模型的请求与响应，相关设置须重新启动后生效，对话不受影响',
    needs: ['paths', 'settings', 'fileStore', 'slots', 'redact'],
    start({ paths, settings, fileStore, slots, redact }, { logger, defer }) {
      const { LUOLI_REQUEST_LOG: enabled, LUOLI_REQUEST_LOG_DAYS: retentionDays } =
        settings.values();
      const logging = openRequestLogging({
        path: paths.requests,
        state: { enabled, retentionDays },
        fileStore,
        logger,
        secrets: { redact },
        fetch: send,
      });
      // 已经开始记的写完再关
      defer(() => logging.close());
      defer(followRequestLog(settings, logging));
      defer(slots.modelFetch.register(logging.fetch));
      return logging;
    },
  });

export const requests = requestsVia();
