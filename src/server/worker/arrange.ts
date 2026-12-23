import type { InstalledTool, ToolDefinition } from '../../core/index.js';
import { sendFileToolNames } from '../send-files/tools.js';
import { lookups, lookupsOver, lookupsPerReply, lookupsSpent } from './lookups.js';
import { stopWorkerToolName, workerToolName } from './service.js';

// 能分派 worker 时她自己的工具（交给核心的 arrangeTools）：这一次回复里真有 run_worker 才换——总开关、它自己的开关都
// 开着，回复前的钩子也没去掉它；没有时只去掉中止的工具，别的原样，否则查服务的事两头都做不了。worker 的工具不经过这里（见 service.ts）

/** 只归 worker 的工具：读文档、调服务、测试监听。它们的开关照旧，管的是 worker 有没有 */
const workerOnly: ReadonlySet<string> = new Set(['read_docs', 'call_service', 'try_monitor']);

/**
 * 不能分派时中止的工具也去掉（关掉开关以前派出的可能还在做，她这时看不到、也中止不了）。能分派时：去掉只归 worker 的；
 * replacements 里同名的换成那一份（她的建任务、改任务、查动态、发送文件；分派 worker 的那一份讲以文件交付，要两个发送
 * 工具这一次都在、会话的平台也发得了才换，和 worker 有没有 save_text_file 是同一个条件，canSend 是平台那一半）；自己查的
 * 合计有次数，按一步算：已经查满了，或者加上这一步一起发出的会超出，这一步的查询就都不执行，照正常的结果各返回一句话，
 * 各记一行日志 reply.lookup_limited（不算出错，她照着去分派；used 是之前查过几次，asked 是这一步要查几次）。没有执行的
 * 不占次数。次数记在这一份里：核心一次回复只调用一次，下一次回复从头数。出错的也算；参数不合结构的没有执行，不算
 */
export function arrangeForDispatch(
  tools: readonly InstalledTool[],
  replacements: readonly ToolDefinition[],
  canSend: () => boolean,
): readonly InstalledTool[] {
  const names = new Set(tools.map(({ definition }) => definition.name));
  if (!names.has(workerToolName)) {
    return names.has(stopWorkerToolName)
      ? tools.filter(({ definition }) => definition.name !== stopWorkerToolName)
      : tools;
  }
  const replaced = new Map(replacements.map((definition) => [definition.name, definition]));
  if (!sendFileToolNames.every((name) => names.has(name)) || !canSend()) {
    replaced.delete(workerToolName);
  }
  let used = 0;
  // 这一步怎么办，在它的第一个查询执行时定下，同一步里后面的照着做：放行的会让 used 变大，不能各算各的
  let step: { calls: readonly string[]; used: number; asked: number } | undefined;
  const limited = (definition: ToolDefinition): ToolDefinition => ({
    ...definition,
    execute(input, ctx) {
      const calls = ctx.stepCalls ?? [definition.name];
      if (step?.calls !== calls) {
        step = { calls, used, asked: calls.filter((name) => lookups.has(name)).length };
      }
      if (step.used + step.asked > lookupsPerReply) {
        ctx.logger.info(
          { limit: lookupsPerReply, used: step.used, asked: step.asked },
          'reply.lookup_limited',
        );
        return (step.used >= lookupsPerReply ? lookupsSpent : lookupsOver)(lookupsPerReply);
      }
      used++;
      return definition.execute(input, ctx);
    },
  });
  return tools
    .filter(({ definition }) => !workerOnly.has(definition.name))
    .map((tool) => {
      const definition = replaced.get(tool.definition.name) ?? tool.definition;
      return {
        ...tool,
        definition: lookups.has(definition.name) ? limited(definition) : definition,
      };
    });
}
