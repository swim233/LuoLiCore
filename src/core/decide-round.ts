/**
 * 这一轮是不是「自行决定」的回复（ADR-0014）：触发全是处理方式为自行决定的任务（监听任务查到了新的，
 * 或者定时任务到点；tasks 都带 decide），没有人的触发（triggers 是空的）。混着别的触发（有人找她、
 * 触发回复的定时任务或监听任务、监听失败、插件写的事件）时照普通回复处理。不给的一项当作空的。
 *
 * 核心自己不看任务，这条规则放在这里给两边共用，两边拿同一次回复的任务和触发者问它，结果必须一致：
 * - 核心服务的会话管理：是的时候把认约定标记的函数交给核心（ReplyOptions.discard），回了标记就不写入；
 * - Telegram 前端：是的时候把这次回复要发的整条攒到最后，回了标记（finish 段带 discarded）就一条都不发。
 */
export function decideRound(
  tasks: readonly { decide?: true }[] | undefined,
  triggers: readonly unknown[] | undefined,
): boolean {
  return (
    tasks !== undefined &&
    tasks.length > 0 &&
    tasks.every((task) => task.decide === true) &&
    (triggers?.length ?? 0) === 0
  );
}
