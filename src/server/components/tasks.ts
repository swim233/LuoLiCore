import { createReadFeedTool, createTryMonitorTool } from '../monitors/tools.js';
import { taskRoutes } from '../tasks/api.js';
import type { TaskService } from '../tasks/service.js';
import { createDispatchedTaskTools, createTaskTools } from '../tasks/tools.js';
import { tryMonitorName } from '../tool-names.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    tasks: TaskService;
  }
}

/**
 * 任务（见 ../tasks/service.ts），还没迁：监听的工具也经它取条目、查会话收不收。迁的时候要保持在安装插件之前启动好：插件在安装时
 * 就会用 ctx.tasks，它启动得慢的话，安装等满 10 秒，之后等组件又等 10 秒，核心服务要约 21 秒才启动好
 */
export const tasks = declareComponent({
  name: 'tasks',
  routes: taskRoutes,
  tools: {
    groups: [
      {
        id: 'tasks',
        title: '任务',
        desc: '创建、查看、修改、取消定时任务与监听任务。',
        tools: ['create_task', 'list_tasks', 'cancel_task', 'update_task'],
      },
      {
        id: 'monitors',
        title: '监听',
        desc: '测试监听任务的描述，查看监听任务保存的条目。',
        tools: [tryMonitorName, 'read_feed'],
        needsService: true,
      },
    ],
    define(tasks, { serving, monitors }) {
      if (!serving) return createTaskTools(tasks);
      const { services } = serving;
      return [
        // 「测试监听」关着时说明里没有监听的部分，结果里的服务名称照旧要
        ...createTaskTools(tasks, monitors ? { monitors: { services } } : { services }),
        ...(monitors
          ? [
              createTryMonitorTool({
                layer: serving,
                checkConversation: (id) => tasks().allows(id),
              }),
            ]
          : []),
        createReadFeedTool({ tasks }),
      ];
    },
    variants: {
      // 创建监听任务、改请求的接口和参数都交给 worker
      dispatching: (tasks, { serving, monitors }) =>
        serving
          ? [
              ...(monitors ? createDispatchedTaskTools(tasks, { services: serving.services }) : []),
              createReadFeedTool({ tasks, dispatching: true }),
            ]
          : [],
    },
  },
});
