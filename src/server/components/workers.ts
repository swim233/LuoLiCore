import { stopWorkerToolName, workerToolName } from '../tool-names.js';
import { workerRoutes } from '../worker/api.js';
import type { Workers } from '../worker/service.js';
import { createRunWorkerTool, createStopWorkerTool } from '../worker/tool.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    workers: Workers;
  }
}

/** worker（见 ../worker/service.ts），还没迁。它自己不能再派、不能中止别的 */
export const workers = declareComponent({
  name: 'workers',
  routes: workerRoutes,
  tools: {
    groups: [
      {
        id: 'worker',
        title: 'worker',
        tools: [workerToolName, stopWorkerToolName],
        master: 'LUOLI_WORKER',
        worker: false,
      },
    ],
    define: (workers, { serving }) => [
      createRunWorkerTool(workers, serving?.services ?? []),
      createStopWorkerTool(workers),
    ],
    variants: {
      // 说明里讲以文件交付；她这一次发得了文件时才换（见 ../worker/arrange.ts）
      dispatching: (workers, { serving }) => [
        createRunWorkerTool(workers, serving?.services ?? [], { delivering: true }),
      ],
    },
  },
});
