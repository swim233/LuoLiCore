import type { Task, Trigger } from '../../core/index.js';

// 任务、worker 是谁要求的：从触发这次回复的几条消息里认人，写成给人看、给模型看的样子

/** 没成和原因；任务服务的几个操作也用它 */
export type Failure = { ok: false; error: string };
export const fail = (error: string): Failure => ({ ok: false, error });

/** 发言人：名字，有 uid 时加上 */
function personOf(author: Trigger['author']): string {
  return author.id === undefined ? author.name : `${author.name}（uid ${author.id}）`;
}

/**
 * 任务是谁让建的，接在「由」后面：人是 personOf，插件建的（ADR-0030）是「插件 {插件名} 」（后面带一个空格，
 * 接「于」「创建」时和拉丁字母的插件名隔开）
 */
export function creatorOf(task: Pick<Task, 'source' | 'plugin'>): string {
  return task.plugin === undefined ? personOf(task.source.author) : `插件 ${task.plugin} `;
}

/**
 * 谁让建的：触发这次回复的消息里挑一条。只有一个人时就是他最后那条；几个人一起触发时看 requestedBy
 * （uid，没有 uid 时写名字），没写或对不上时说明怎么写
 */
export function sourceOf(
  triggers: readonly Trigger[],
  requestedBy: string | undefined,
): { ok: true; trigger: Trigger } | Failure {
  if (triggers.length === 0) {
    return fail('只能在有人要求时创建任务：本次回复由任务触发之类的事件引起，不是某个人发来的消息');
  }
  const people = peopleOf(triggers);
  if (people.size === 1) return { ok: true, trigger: triggers.at(-1)! };
  if (!requestedBy?.trim()) {
    return fail(
      `本次回复由多人的消息共同触发（${listOf(people)}），请用 requested_by 写明是谁要求创建的：填 <message> 里的 uid，没有 uid 时填名字`,
    );
  }
  const requested = requestedTriggers(triggers, requestedBy);
  return requested.ok ? { ok: true, trigger: requested.triggers.at(-1)! } : requested;
}

/** 认是不是同一个人：有 uid 按 uid，没有时按名字 */
export const personKey = ({ author }: Trigger) =>
  author.id === undefined ? `name:${author.name}` : `id:${author.id}`;

/** 触发这次回复的几个人，照第一次出现的先后 */
const peopleOf = (triggers: readonly Trigger[]) =>
  new Map(triggers.map((trigger) => [personKey(trigger), trigger.author]));

const listOf = (people: ReadonlyMap<string, Trigger['author']>) =>
  [...people.values()].map(personOf).join('、');

/**
 * 触发这次回复的消息里 requestedBy（uid，没有 uid 时写名字）那个人的几条。没写、触发的只有一个人时是全部；没有人触发
 * 时写了、对不上、对上不止一个人时说明
 */
export function requestedTriggers(
  triggers: readonly Trigger[],
  requestedBy: string | undefined,
): { ok: true; triggers: readonly Trigger[] } | Failure {
  const wanted = requestedBy?.trim();
  if (!wanted) return { ok: true, triggers };
  if (triggers.length === 0) {
    return fail('本次回复由任务触发之类的事件引起，不是某个人发来的消息，请勿填写 requested_by');
  }
  const people = peopleOf(triggers);
  if (people.size === 1) return { ok: true, triggers };
  const byId = triggers.filter(({ author }) => author.id === wanted);
  const matched = byId.length > 0 ? byId : triggers.filter(({ author }) => author.name === wanted);
  if (matched.length === 0) return fail(`requested_by 与本次触发的人不匹配：${listOf(people)}`);
  if (peopleOf(matched).size > 1) {
    return fail(`requested_by 匹配到不止一个人，请改填 uid：${listOf(people)}`);
  }
  return { ok: true, triggers: matched };
}
