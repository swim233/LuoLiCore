import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPromptFiles, type PromptSource } from './prompt-files.js';

/**
 * 测试用的内置提示目录：搬出时原文的一份固定副本（含 system.md），测试里逐字核对的就是它。
 * 仓库的 prompts/ 随时会调，测试不读它的内容，改了措辞也不影响测试
 */
export const fixturePrompts = fileURLToPath(new URL('./fixtures/prompts/', import.meta.url));

/** 固定副本里一个文件的原文（去掉首尾空白） */
export const fixture = (file: string) => readFileSync(join(fixturePrompts, file), 'utf8').trim();

/** 测试用的提示词来源：固定副本里的内置提示照常每次读，人设换成给定的文字 */
export function testPrompts(persona: string): PromptSource {
  const files = createPromptFiles({ dir: fixturePrompts });
  return { load: async () => ({ ...(await files.load()), persona }) };
}

// 固定副本里几段原文的手抄，填好变量的样子，测试逐字核对用。期望值照原文手写，不经正式代码的填法，
// 填变量出错时才对不上；固定副本改了要跟着改这里

/**
 * message-format.md：附在人设之后的格式说明（没开图片的描述：句末的 {{imageCaptionNote}} 填空，独占一行的
 * {{replyCaptionNote}} 整行去掉）
 */
export const messageFormatNote = `## 消息格式

每条用户消息都包在 <message> 标签里，标签属性由平台提供：
- from：发言人当时的显示名，称呼对方时用它。
- uid：发言人不变的 id，有时没有。uid 相同就是同一个人，即使 from 不同（改过名）；from 相同而 uid 不同是两个人。没有 uid 时按 from 区分。
- time：消息发出的时间。最后一条消息的 time 可以当作现在的时间。
- 标签之间的图片是这条消息附带的。
你之前的回复若以「（回复被中止）」结尾，表示那条回复被用户中途打断，没有说完。
回复时只写正文，不要输出 <message> 标签或「（回复被中止）」，也不要在开头加自己的名字。`;

/** conversation.md：「当前会话」一节 */
export const titleSection = (title: string) => `## 当前会话\n\n名称：${title}`;

/** prior-summary.md：「之前的对话摘要」一节 */
export const summarySection = (summary: string) =>
  `## 之前的对话摘要\n\n以下是本会话更早内容的摘要，原文已不在上下文中。\n\n${summary}`;

/** cleared.md：清空以后的「之前的对话」一节 */
export const clearedSection = (time: string) => `## 之前的对话\n\n更早的对话已在 ${time} 被清空。`;

/** summary-scope-idle.md：空闲切段、手动压缩整段时的摘要范围 */
export const wholeSegmentScope = '本段的全部消息，以及其中你的回复。';

/** summary.md：摘要指令（没开记忆，{{memoryNote}} 那一行整行去掉）；scope 是摘要范围，maxChars 是字数上限 */
export function summaryInstruction(scope: string, maxChars: number): string {
  return `（以下为系统指令，非对话消息）

现在暂停对话。请为以上内容写一份摘要，供你之后继续参与这个会话时参考。这份摘要会替代原文：之后你只能看到摘要，以及摘要之后的新消息。

摘要范围：
- 「之前的对话摘要」里的全部内容（如果有）；
- ${scope}

写法：
- 用中性的第三人称客观记录，不用你的角色口吻，不写感想或评价。
- 提到人时写显示名，第一次出现时附上 uid，如「小明（uid 123456）」；没有 uid 的只写名字。改过名的注明「原名 某某」。
- 只记事实，不推测；不确定的不写。
- 保留以后可能用得上的信息：
  1. 每个人的身份、关系、偏好、习惯，以及透露过的个人信息（如宠物、工作、计划）；
  2. 正在进行或悬而未决的话题、问题、约定、待办，以及由谁负责；
  3. 大家对你提出的要求或纠正（如称呼、说话方式、不要做的事）；
  4. 重要的结论、决定，以及数字、日期、链接等具体信息；
  5. 图片中与对话有关的内容，用文字描述。
- 闲聊、寒暄、重复的内容省略，或一笔带过。
- 与之前的摘要合并：新信息与旧信息冲突时以新的为准；仍然有效的旧信息保留，过时的删去。
- 按主题分组，用简短的条目；需要时注明大致时间，如「10 月 30 日晚」。
- 总长度不超过 ${maxChars} 字。

只输出摘要正文，不要标题、开场白或结束语。`;
}
