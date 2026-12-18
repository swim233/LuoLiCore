import { config } from 'zod';

/* 页面的 CSP 不许 eval（ADR-0034）：zod（AI SDK 用它）建对象的校验时会试一次 Function('')，看能不能编译出更快的
   校验，被 CSP 挡下、报一次违规。这里让它直接走不编译的那条路、不去试。要在别的模块建校验之前运行：main.tsx 的
   第一个 import 就是这个文件 */
config({ jitless: true });
