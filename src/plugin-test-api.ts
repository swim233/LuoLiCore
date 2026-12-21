// 插件的测试用的入口文件（ADR-0014）：只给插件的测试文件（*.test.*、test-*.*）引，插件的非测试文件、
// src/ 下的代码都不能引（lint 规则保证）。转出测试用的本地 HTTP 服务（不访问外网），照核心服务的接法装上插件的
// 办法（ADR-0030，经真的插件宿主），和像核心那样调一次工具的几样；这个文件只引 ./net/test-server.js 和
// ./server/plugin-host/trial.js
export {
  closeAll,
  ok,
  onClose,
  onlyLoopback,
  router,
  serve,
  status,
  type Handler,
  type TestServer,
} from './net/test-server.js';
export {
  caller,
  recorder,
  toolError,
  trialPlugin,
  type LogEntry,
  type PluginTrial,
} from './server/plugin-host/trial.js';
