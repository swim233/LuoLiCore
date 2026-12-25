import { isToolUIPart } from 'ai';
import type { ForwardOrigin, Message, ReplyTarget } from './message.js';
import { fill, type PromptTexts } from './prompt-files.js';
import { formatRef } from './refs.js';
import type { Memory, StoredSegment } from './storage/types.js';

/**
 * 回复的排版说明（ADR-0020）：回复会怎么显示，三种之一，各是一个内置提示词。markdown-math 是 Markdown
 * 与公式，markdown 是 Markdown，plain 是纯文字。哪个会话用哪一种由调用方定，核心不认识平台
 */
export type ReplyFormat = 'markdown-math' | 'markdown' | 'plain';

/** 每种排版说明在 PromptTexts 里的键 */
const replyFormatTexts = {
  'markdown-math': 'replyFormatMarkdownMath',
  markdown: 'replyFormatMarkdown',
  plain: 'replyFormatPlain',
} as const satisfies Record<ReplyFormat, keyof PromptTexts>;

/**
 * system 里「之前的对话」那一节的附注：summary 接在摘要那一节的头一句末尾，cleared 接在「已被清空」那一句末尾，都在
 * 句号之前（提示词文件里的 {{note}}）。核心不认识写的是什么，由调用方给（如核心服务在检索、读取历史消息的两个工具
 * 都给时，说明原文仍能查到）。不给、是空的时那里什么都不加，system 和没有这一项时逐字节相同
 */
export type PriorNotes = { summary?: string; cleared?: string };

/** 拼 system 时除了提示词和段以外的几项（见 systemPrompt） */
export type SystemOptions = {
  /** 回复的排版（三种里的一种）；不给时 system 里没有这一节 */
  replyFormat?: ReplyFormat | undefined;
  /** 图像描述生成开着时为 true，格式说明里多两句 */
  imageCaptions?: boolean;
  /** 「之前的对话」那一节的附注 */
  priorNotes?: PriorNotes | undefined;
  /** 格式说明里讲事件类型的那一行末尾接的一句（见 withEventNote） */
  eventNote?: string | undefined;
  /** 用户消息的标签带编号（见 formatForModel），格式说明里多两行 */
  messageIds?: boolean | undefined;
};

/**
 * 一段的 system：人设、格式说明、回复的排版、当前会话、之前的对话摘要，依次用空行隔开。
 * 越稳定的越靠前（ADR-0004）；后两节一段之内不变，没有内容时整节省略。
 * 回复的排版只在给了 replyFormat 时有（三种里的一种），没给时 system 里没有这一节。
 * imageCaptions：图像描述生成开着（请求里的图换成描述，见 caption-view.ts），格式说明里多两句（image-caption-note.md
 * 接在「标签之间的图片」那一条后面，reply-caption-note.md 接在 reply_text 那一条末尾）；关着时不带，system 和没有
 * 这一项时逐字节相同。
 * 清空的段没有摘要，在摘要的位置写「更早的对话已在某时被清空」，时间是这一段写入的时刻。摘要那一节的头一句、
 * 清空的那一句末尾可以接调用方给的附注（priorNotes，见 PriorNotes）。格式说明里讲事件类型的那一行末尾可以接一句
 * （eventNote，见 withEventNote）；消息带编号时多两行（messageIds，见 withMessageIdNote）。
 * 各节的文字来自这次读到的提示词文件
 */
export function systemPrompt(
  texts: PromptTexts,
  segment: StoredSegment,
  options: SystemOptions = {},
): string {
  const { persona, builtin, summary } = systemParts(texts, segment, options);
  return [persona, ...builtin, ...(summary === undefined ? [] : [summary])].join('\n\n');
}

/**
 * system 的各节，分成三份（/usage 按它分人设、内置说明、会话摘要，ADR-0026）：persona 是人设；builtin 是
 * 中间的几节（格式说明、回复的排版、当前会话，清空的段还有「已被清空」那一句），照次序；summary 是「之前的
 * 对话摘要」那一节（没有摘要、清空的段没有）。systemPrompt 是它们依次用空行连起来
 */
export function systemParts(
  texts: PromptTexts,
  segment: StoredSegment,
  { replyFormat, imageCaptions = false, priorNotes, eventNote, messageIds }: SystemOptions = {},
): { persona: string; builtin: string[]; summary?: string } {
  const builtin = [
    withMessageIdNote(
      withEventNote(
        fill(texts.messageFormat, {
          imageCaptionNote: imageCaptions ? texts.imageCaptionNote : '',
          replyCaptionNote: imageCaptions ? texts.replyCaptionNote : '',
        }),
        eventNote,
      ),
      messageIds,
    ),
  ];
  // 不认识的值（调用方不是 TypeScript 时）、内容是空的：不带这一节
  const formatText =
    replyFormat !== undefined && Object.hasOwn(replyFormatTexts, replyFormat)
      ? texts[replyFormatTexts[replyFormat]]
      : undefined;
  if (formatText) builtin.push(formatText);
  if (segment.conversationTitle) {
    builtin.push(fill(texts.conversation, { title: segment.conversationTitle }));
  }
  if (segment.startReason === 'clear') {
    const time = formatTime(segment.createdAt) ?? segment.createdAt;
    builtin.push(fill(texts.cleared, { time, note: priorNotes?.cleared ?? '' }));
  } else if (segment.priorSummary) {
    return {
      persona: texts.persona,
      builtin,
      summary: fill(texts.priorSummary, {
        summary: segment.priorSummary,
        note: priorNotes?.summary ?? '',
      }),
    };
  }
  return { persona: texts.persona, builtin };
}

/** 格式说明里讲 <event> 的 type 的那一行（prompts/message-format.md；用户可能改过这份文件，不一定还有） */
const eventTypeLine = /^- type：[^\r\n]*/m;

/**
 * 格式说明里讲事件类型的那一行末尾接上一句；找不到那一行时另起一行接在整段最后。不写成提示词文件里的变量：核心服务运行
 * 中会重读仓库里的文件，还没重启的旧版本遇到不认识的变量会报错、回不了话
 */
function withEventNote(format: string, note: string | undefined): string {
  if (!note) return format;
  return eventTypeLine.test(format)
    ? format.replace(eventTypeLine, (line) => line + note)
    : `${format}\n${note}`;
}

/** 格式说明里讲 <message> 的 reply_external 的那一行 */
const replyExternalLine = /^- reply_external：[^\r\n]*/m;

/** 讲 id、reply_id 的两行（用户审过，见 .grill/telegram-ops/brief-r2.md 的 Q5） */
const messageIdNote = [
  '- id：消息的编号，仅供操作消息的工具使用。',
  '- reply_id：被回复的消息的编号，含义同 id；被回复的消息来自别的聊天时没有。',
].join('\n');

/** 消息带编号时，格式说明里讲 reply_external 的那一行后面接上两行；找不到那一行、不写成变量的原因同 withEventNote */
function withMessageIdNote(format: string, messageIds: boolean | undefined): string {
  if (!messageIds) return format;
  return replyExternalLine.test(format)
    ? format.replace(replyExternalLine, (line) => `${line}\n${messageIdNote}`)
    : `${format}\n${messageIdNote}`;
}

/**
 * 这次摘要哪些消息：空闲切段是本段全部；压缩时是 time 早于某一分钟的消息，
 * 或（保留部分里没有带时间的用户消息时）除最后 keep 条之外的
 */
export type SummaryScope =
  { kind: 'idle' } | { kind: 'before'; time: string } | { kind: 'recent'; keep: number };

/** 范围说明：这次摘要（和摘要之前的整理记忆）哪些消息，填进摘要指令、整理的指令的 scope */
function scopeText(texts: PromptTexts, scope: SummaryScope): string {
  return scope.kind === 'idle'
    ? texts.scopeIdle
    : scope.kind === 'before'
      ? fill(texts.scopeBefore, { time: scope.time })
      : fill(texts.scopeRecent, { keep: String(scope.keep) });
}

/**
 * 摘要请求末尾追加的指令。scope 说明这次要摘要哪些消息，maxChars 是字数上限。withMemory：这次摘要请求带着
 * 记忆那一块（ADR-0026），指令里多 summary-memory.md 那一句（填进 memoryNote）；不带时那一行整行去掉
 */
export function summaryInstruction(
  texts: PromptTexts,
  scope: SummaryScope,
  maxChars: number,
  withMemory = false,
): string {
  return fill(texts.summary, {
    scope: scopeText(texts, scope),
    maxChars: String(maxChars),
    memoryNote: withMemory ? texts.summaryMemory : '',
  });
}

/**
 * 切段时写摘要之前，整理记忆那次请求末尾的指令（ADR-0026）：范围同这次的摘要。shared 是这个会话用的是合并后的那份记忆
 * （ADR-0042）
 */
export function curateInstruction(texts: PromptTexts, scope: SummaryScope, shared = false): string {
  return fill(shared ? texts.memoryCurateShared : texts.memoryCurate, {
    scope: scopeText(texts, scope),
  });
}

/**
 * 送模型前的格式化，只改送给模型的副本，存储里的消息不变：
 * 用户消息包成 `<message from="名字" uid="id" time="时间">…</message>`（时间带星期，见 tagTime；发言人
 * 有用户名时 uid 后面多一个 username），带图片时图片在标签之间。messageIds 时标签带平台上的消息编号：自己的 id 在最前面，
 * 回复了同一个聊天里的消息时 reply_id 在 reply_to 前面，平台没给编号的不带；
 * 事件（metadata 有 event 的用户消息）包成 `<event type="task" task="#a3f9c2" time="时间">…</event>`
 * （task 是任务的编号；换成随机编号之前写的事件没有编号，照旧写 `task="t7"`，见 oldTaskRef；插件写的事件
 * 没有 task，`<event type="plugin" time="时间">`；worker 做完、中止、作废的也没有，三种的 type 都写 worker）；
 * 被中止的助手回复末尾加「（回复被中止）」，出错中断的加「（回复出错中断）」；其他消息原样返回。
 */
export function formatForModel(
  message: Message,
  { messageIds = false }: Pick<SystemOptions, 'messageIds'> = {},
): Message {
  if (message.role === 'assistant') return markEnded(message);
  if (message.role !== 'user') return message;
  const texts = message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []));
  const files = message.parts.filter((part) => part.type === 'file');
  if (texts.length === 0 && files.length === 0) return message;

  // 标签属性，按顺序输出，值为 undefined 的不输出。以后加字段在这里加一项，
  // 并在 prompts/message-format.md 里说明
  const time = tagTime(message.metadata?.createdAt);
  const event = message.metadata?.event;
  const tag = event ? 'event' : 'message';
  const attributes: Record<string, string | undefined> = event
    ? {
        type:
          event.type === 'worker-stopped' || event.type === 'worker-voided' ? 'worker' : event.type,
        task:
          'taskId' in event
            ? event.ref === undefined
              ? oldTaskRef(event.taskId)
              : formatRef(event.ref)
            : undefined,
        time,
      }
    : {
        id: messageIds ? message.metadata?.platformMessageId : undefined,
        from: message.metadata?.author?.name,
        uid: message.metadata?.author?.id,
        username: message.metadata?.author?.username,
        time,
        ...forwardAttributes(message.metadata?.forward),
        ...replyAttributes(message.metadata?.replyTo, messageIds),
      };
  const attributeText = Object.entries(attributes)
    .flatMap(([name, value]) =>
      value === undefined ? [] : [` ${name}="${escapeAttribute(value)}"`],
    )
    .join('');
  const open = `<${tag}${attributeText}>`;
  const close = `</${tag}>`;
  const body = texts.length > 0 ? `\n${escapeBody(texts.join('\n'))}` : '';

  if (files.length === 0) {
    // 所有 text part 合成一个，放在第一个 text part 的位置；其他 part 原样保留
    const text = `${open}${body}\n${close}`;
    const firstText = message.parts.findIndex((part) => part.type === 'text');
    return {
      ...message,
      parts: message.parts.flatMap((part, index): Message['parts'] => {
        if (part.type !== 'text') return [part];
        return index === firstText ? [{ ...part, text }] : [];
      }),
    };
  }
  // 带图片：标签拆成两段，把图片包在中间。没有图片的消息仍是上面一个 text part，前缀不变
  return {
    ...message,
    parts: [
      { type: 'text', text: `${open}${body}` },
      ...message.parts.filter((part) => part.type !== 'text'),
      { type: 'text', text: close },
    ],
  };
}

/**
 * 转发的来源（ADR-0020）：forward_from、forward_type、forward_uid、forward_username、forward_time，没有
 * 转发时一项都没有。forward_time 不带星期
 */
function forwardAttributes(forward: ForwardOrigin | undefined): Record<string, string | undefined> {
  if (!forward) return {};
  return {
    forward_from: forward.name,
    forward_type: forward.type,
    forward_uid: forward.uid,
    forward_username: forward.username,
    forward_time: formatTime(forward.createdAt),
  };
}

/**
 * 被回复的消息（ADR-0020）：reply_to、reply_uid、reply_username、reply_time、reply_text、reply_external，
 * 不是回复时一项都没有。被回复的是助手自己的消息时 reply_to 写「你」、不写 reply_uid、reply_username。
 * reply_time 不带星期。messageIds 时最前面多一个 reply_id
 */
function replyAttributes(
  replyTo: ReplyTarget | undefined,
  messageIds: boolean,
): Record<string, string | undefined> {
  if (!replyTo) return {};
  return {
    reply_id: messageIds ? replyTo.platformMessageId : undefined,
    reply_to: replyTo.assistant ? '你' : replyTo.name,
    reply_uid: replyTo.assistant ? undefined : replyTo.uid,
    reply_username: replyTo.assistant ? undefined : replyTo.username,
    reply_time: formatTime(replyTo.createdAt),
    reply_text: replyTo.text,
    reply_external: replyTo.external ? 'true' : undefined,
  };
}

/**
 * 请求末尾的记忆那一块（ADR-0019）：填好 prompts/memory.md，count 是普通记忆的条数，memories 是各条，一条一行
 * （见 memoryLine），次序照给的（存储列出的次序，新增的先后）。有往事时在各条之前多一行（prompts/memory-digest.md，
 * 往事的内容同各条的写法压成一行、转义）；没有往事时那一行整行去掉，和没有往事这回事时逐字节相同。普通记忆一条都
 * 没有时（只有往事）各条那一行同样去掉。不包 <message>，不写进历史；普通记忆和往事都没有时调用方不带这一块，
 * 不调用它。shared 是这个会话用的是合并后的那份（ADR-0042），用 prompts/memory-shared.md；related 是这时在各条之后
 * 另附的几条（prompts/memory-groups.md，见 RelatedMemory），一条都没有时那一段整段去掉
 */
export function memoryPrompt(
  texts: Pick<PromptTexts, 'memory' | 'memoryShared' | 'memoryDigest' | 'memoryGroups'>,
  memories: readonly Memory[],
  digest?: Pick<Memory, 'content'>,
  shared = false,
  related: readonly RelatedMemory[] = [],
): string {
  return fill(shared ? texts.memoryShared : texts.memory, {
    count: String(memories.length),
    digest: digest ? fill(texts.memoryDigest, { digest: memoryText(digest.content) }) : '',
    memories: memories.map(memoryLine).join('\n'),
    groups:
      related.length > 0
        ? fill(texts.memoryGroups, { memories: related.map(relatedLine).join('\n') })
        : '',
  });
}

/**
 * 别的会话的记忆里和这个会话的用户有关的一条（ADR-0042）：title 是那个会话此刻的名称，updatedAt 是最后改动的时间。
 * 挑哪几条由调用方定（见 createConversation 的 relatedMemories）
 */
export type RelatedMemory = { title: string } & Pick<Memory, 'content' | 'updatedAt'>;

/**
 * 另附的一条的写法，如 `- 群「周五桌游」（2026-12-20）小林（uid 1001）…`，不带编号。名称、内容都是别的会话里的人能左右的：
 * 写法同自己的各条，另外像消息的正文那样转义（见 escapeBody），冒充不了这个会话的消息和事件。名称里的「」换成『』，关不上
 * 外面的引号，冒充不了后面的日期和内容
 */
function relatedLine({ title, updatedAt, content }: RelatedMemory): string {
  const outside = (text: string) => escapeBody(memoryText(text));
  const name = outside(title).replaceAll('「', '『').replaceAll('」', '』');
  return `- 群「${name}」（${localDay(updatedAt)}）${outside(content)}`;
}

/**
 * 一条记忆在那一块里的写法：`#` 加编号、全角括号里的最后改动的日期（按本机时区，和 <message> 的 time
 * 同一个时区）、内容，如 `#a3f9c2（2026-11-20）小明希望被称为「明哥」`。内容的写法见 memoryText
 */
export function memoryLine({
  ref,
  updatedAt,
  content,
}: Pick<Memory, 'ref' | 'updatedAt' | 'content'>): string {
  return `${formatRef(ref)}（${localDay(updatedAt)}）${memoryText(content)}`;
}

/**
 * 记忆的内容在请求里的写法（记忆那一块、合并请求里的记忆都是）：换行等空白压成一个空格（一条只占一行），以
 * <memory、</memory 开头的 < 转义（不分大小写），内容关不上这一块
 */
function memoryText(content: string): string {
  return content
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/<(?=\/?memory)/gi, '&lt;');
}

/** ISO 时间按本机时区的日期 `YYYY-MM-DD`；无法解析时是空的 */
export function localDay(iso: string): string {
  return formatTime(iso)?.slice(0, 10) ?? '';
}

/** 日期加星期：`2026-12-19（周六）`，按本机时区（合并往事的指令里的今天、cutoff） */
function dayWithWeekday(date: Date): string {
  return `${localDay(date.toISOString())}（${weekdayNames[date.getDay()]}）`;
}

/** 合并往事的指令（prompts/memory-merge.md）：today 是今天，cutoff 是早于它的才合并的那一天，都按本机时区 */
export function mergeInstruction(
  texts: Pick<PromptTexts, 'memoryMerge'>,
  today: Date,
  cutoff: Date,
): string {
  return fill(texts.memoryMerge, { today: dayWithWeekday(today), cutoff: dayWithWeekday(cutoff) });
}

/** worker 的指令（prompts/worker.md）：maxChars 是结论的字数上限；note 是末尾另起一行接的一句（「结论的写法」在最后） */
export function workerInstruction(
  texts: Pick<PromptTexts, 'worker'>,
  maxChars: number,
  note?: string,
): string {
  const text = fill(texts.worker, { maxChars: String(maxChars) });
  return note === undefined ? text : `${text}\n${note}`;
}

/**
 * worker 的请求开头的那条 user 消息（prompts/worker-input.md）：现在的时间（`2026-12-22 16:40（周二）`，按本机时区）和
 * 工作说明（原样）
 */
export function workerInput(
  texts: Pick<PromptTexts, 'workerInput'>,
  now: Date,
  instructions: string,
): string {
  const time = `${formatTime(now.toISOString())}（${weekdayNames[now.getDay()]}）`;
  return fill(texts.workerInput, { time, instructions });
}

/** 合并请求里还没有往事时，往事那里写的字 */
const noDigest = '尚无';

/** 往事有几段：几个会话的记忆合并时各会话的往事一行一段接在一起（ADR-0042），合并往事、整理写的都是一段 */
export function digestParagraphs(digest: Pick<Memory, 'content'> | undefined): string[] {
  return digest ? digest.content.split('\n').filter((line) => line.trim() !== '') : [];
}

/**
 * 合并请求里唯一的一条 user 消息（prompts/memory-merge-input.md）：往事（没有时写「尚无」）和各条（见 mergeLine，
 * 次序照给的）。往事和各条的内容写法同记忆那一块（见 memoryText）；paragraphs 时往事有几段就写几行，不然压成一行
 */
export function mergeInput(
  texts: Pick<PromptTexts, 'memoryMergeInput'>,
  digest: Pick<Memory, 'content'> | undefined,
  memories: readonly Memory[],
  { paragraphs = false }: { paragraphs?: boolean } = {},
): string {
  const parts = paragraphs ? digestParagraphs(digest) : digest ? [digest.content] : [];
  return fill(texts.memoryMergeInput, {
    digest: parts.length > 0 ? parts.map(memoryText).join('\n') : noDigest,
    memories: memories.map(mergeLine).join('\n'),
  });
}

/**
 * 合并请求里一条记忆的写法：`#` 加编号、全角括号里的新增和最后改动的日期（按本机时区）、内容，如
 * `#d81031（新增 2026-12-08，改动 2026-12-14）小明（uid 123）：……`
 */
function mergeLine({
  ref,
  createdAt,
  updatedAt,
  content,
}: Pick<Memory, 'ref' | 'createdAt' | 'updatedAt' | 'content'>): string {
  return `${formatRef(ref)}（新增 ${localDay(createdAt)}，改动 ${localDay(updatedAt)}）${memoryText(content)}`;
}

/**
 * 任务的旧编号：t 加任务的整数 id，如 t7（ADR-0019 换成随机编号之前的写法）。只剩一个用处：
 * metadata 里没有编号的旧事件，送模型时 task 属性照旧这样写，发给模型的字和以前一样，前缀缓存不动
 */
function oldTaskRef(id: number): string {
  return `t${id}`;
}

/**
 * 中途结束的回复在送模型的内容最末加标记：最后一段是文字时接在它后面；最后是工具段时另起一步，
 * 模型看到的是工具结果之后的一条助手消息；其他（如推理）在末尾加一个文字段
 */
function markEnded(message: Message): Message {
  const marker = message.metadata?.aborted
    ? '（回复被中止）'
    : message.metadata?.failed
      ? '（回复出错中断）'
      : undefined;
  if (marker === undefined) return message;
  const last = message.parts.findLastIndex((part) => part.type !== 'step-start');
  const lastPart = message.parts[last];
  if (lastPart?.type === 'text') {
    return {
      ...message,
      parts: message.parts.map((part, index) =>
        index === last ? { ...lastPart, text: `${lastPart.text}\n${marker}` } : part,
      ),
    };
  }
  const markerPart = { type: 'text' as const, text: marker };
  return {
    ...message,
    parts:
      lastPart && isToolUIPart(lastPart)
        ? [...message.parts, { type: 'step-start' }, markerPart]
        : [...message.parts, markerPart],
  };
}

/**
 * 星期的写法，下标同 Date 的 getDay（0 是周日）。标签的 time 用它；洛璃服务里任务的「下次触发：…（周日）」、
 * 认她写的星期也用这一份
 */
export const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/**
 * 标签（<message>、<event>）的 time：formatTime 的写法后面一个空格加星期（`2026-12-05 14:02 周六`），
 * 按进程所在时区，星期和日期是同一天；无法解析时不输出。只给这两处的 time 用：forward_time、reply_time、
 * 清空那一句、记忆的日期、压缩划界线用的时间照旧用 formatTime，不带星期
 */
function tagTime(iso: string | undefined): string | undefined {
  const time = formatTime(iso);
  if (time === undefined) return undefined;
  return `${time} ${weekdayNames[new Date(iso!).getDay()]}`;
}

/** ISO 时间按进程所在时区格式化为 `YYYY-MM-DD HH:mm`；无法解析时不输出 */
export function formatTime(iso: string | undefined): string | undefined {
  if (iso === undefined) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * 正文只处理会被当成标签的部分：<message、</message、<event、</event 开头的 <（不分大小写），
 * 用户消息与事件的正文都这样转，谁也冒充不了另一种。代码里的 a < b、<div> 等保持原样。
 * 图片的描述换进消息时同样这样转（见 caption-view.ts）
 */
export function escapeBody(text: string): string {
  return text.replace(/<(?=\/?(?:message|event))/gi, '&lt;');
}
