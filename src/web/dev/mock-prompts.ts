import { ApiError } from '../model/api';
import { checkPrompt, checkText } from '../model/prompts-rules';
import type { PromptItem, PromptProblem, PromptsResponse } from '../../server/types';
import { devUi } from './demo-state';

/* 模拟的提示词（开发模式）：形状和洛璃服务的 GET、PUT /api/prompts 一致（十五个，人设在最前；必需和可选的变量名照真的清单；
   改没改过、能不能恢复），保存照服务的规矩查（内容不能是空的、缺必需的变量、有不认识的变量，人设不查变量）。
   内容是演示用的假文字，人设也是假的；三个回复的排版说明（ADR-0020）用的是仓库里的原文。保存的结果（成功、被拒、失败）和读取的结果由演示面板里的开关定（devUi）。 */

interface Def {
  id: string;
  file: string;
  required: string[];
  optional: string[];
  /** 默认内容；没有（人设）就不能恢复 */
  base?: string;
  text: string;
}

const DEFS: Def[] = [
  {
    id: 'persona',
    file: '~/luoli/persona.md',
    required: [],
    optional: [],
    text: '你是洛璃，一个住在群里的助手。\n\n说话简短、自然，像群里的朋友。被问到不确定的事，先说明不确定，再给出判断。\n\n（演示用的假人设）',
  },
  {
    id: 'message-format',
    file: 'prompts/message-format.md',
    required: [],
    optional: [],
    base: '## 消息格式\n\n每条用户消息包在 <message> 标签中：\n\n- from：发言人的显示名称。\n- uid：发言人的 id，仅在平台提供时存在。\n- time：发送时间，按服务器时区。\n\n<event> 标签表示非用户发出的事件，其 time 可视为当前时间。\n\n（演示内容）',
    text: '',
  },
  {
    id: 'reply-format-markdown-math',
    file: 'prompts/reply-format-markdown-math.md',
    required: [],
    optional: [],
    base: '## 回复的排版\n\n你的回复按 Markdown 排版后显示。可用的写法：\n- 行内：**加粗**、*斜体*、~~删除线~~、`行内代码`、[链接文字](网址)。\n- 标题：# 至 ######。\n- 列表：有序、无序，可嵌套；任务列表写 - [ ] 与 - [x]。\n- 引用：行首写 >。\n- 代码块：前后各一行 ```，可在开头的 ``` 后标注语言。\n- 表格：最多 20 列。\n- 分隔线：单独一行 ---。\n- 公式：行内写 $…$ 或 \\(…\\)；单独成行写 $$…$$ 或 \\[…\\]。\n换行：一个回车即换行，空一行分段。\n以下内容不会排版，原样显示为文字：HTML 标签、下划线与剧透等 Markdown 以外的标记。图片不会显示，仅显示为链接。',
    text: '',
  },
  {
    id: 'reply-format-markdown',
    file: 'prompts/reply-format-markdown.md',
    required: [],
    optional: [],
    base: '## 回复的排版\n\n你的回复按 Markdown 排版后显示。可用的写法：\n- 行内：**加粗**、*斜体*、~~删除线~~、`行内代码`、[链接文字](网址)。\n- 标题：# 至 ######。\n- 列表：有序、无序，可嵌套；任务列表写 - [ ] 与 - [x]。\n- 引用：行首写 >。\n- 代码块：前后各一行 ```，可在开头的 ``` 后标注语言。\n- 表格。\n- 分隔线：单独一行 ---。\n换行：一个回车即换行，空一行分段。\n以下内容不会排版，原样显示为文字：公式、HTML 标签、下划线等 Markdown 以外的标记。图片不会显示，仅显示为链接。',
    text: '',
  },
  {
    id: 'reply-format-plain',
    file: 'prompts/reply-format-plain.md',
    required: [],
    optional: [],
    base: '## 回复的排版\n\n你的回复原样显示为文字，不会排版：Markdown 符号与 HTML 标签都会原样显示。',
    text: '',
  },
  {
    id: 'conversation',
    file: 'prompts/conversation.md',
    required: ['title'],
    optional: [],
    base: '## 当前会话\n\n{{title}}',
    text: '',
  },
  {
    id: 'prior-summary',
    file: 'prompts/prior-summary.md',
    required: ['summary'],
    optional: [],
    base: '## 之前的对话摘要\n\n以下是更早对话的摘要，供参考：\n\n{{summary}}',
    text: '',
  },
  {
    id: 'cleared',
    file: 'prompts/cleared.md',
    required: ['time'],
    optional: [],
    base: '更早的对话已在 {{time}} 被清空。',
    text: '',
  },
  {
    id: 'summary',
    file: 'prompts/summary.md',
    required: ['scope'],
    optional: ['maxChars'],
    base: '请为{{scope}}写一份摘要，供之后的对话参考。\n\n- 保留仍在进行的话题、约定与待办。\n- 保留各人的称呼与偏好。\n- 不超过 {{maxChars}} 个字符。\n\n（演示内容）',
    text: '请为{{scope}}写一份摘要，供之后的对话参考。\n\n- 保留仍在进行的话题、约定与待办。\n- 保留各人的称呼与偏好。\n- 使用中文。\n- 不超过 {{maxChars}} 个字符。\n\n（演示内容）',
  },
  {
    id: 'summary-scope-idle',
    file: 'prompts/summary-scope-idle.md',
    required: [],
    optional: [],
    base: '以上全部对话',
    text: '',
  },
  {
    id: 'summary-scope-before',
    file: 'prompts/summary-scope-before.md',
    required: ['time'],
    optional: [],
    base: '{{time}} 之前的全部对话',
    text: '',
  },
  {
    id: 'summary-scope-recent',
    file: 'prompts/summary-scope-recent.md',
    required: ['keep'],
    optional: [],
    base: '除最近 {{keep}} 条消息以外的全部对话',
    text: '',
  },
  {
    id: 'tool-limit',
    file: 'prompts/tool-limit.md',
    required: [],
    optional: [],
    base: '已到达本次回复的步数或时限。请不再调用工具，根据已有的信息直接作答。\n\n（演示内容）',
    text: '',
  },
  {
    id: 'memory',
    file: 'prompts/memory.md',
    required: ['memories'],
    optional: ['count'],
    base: '<memory>\n以下是此会话的记忆，共 {{count}} 条。\n{{memories}}\n</memory>\n\n（演示内容）',
    text: '',
  },
  {
    id: 'memory-off',
    file: 'prompts/memory-off.md',
    required: [],
    optional: [],
    base: '<memory>\n记忆功能已关闭，此会话已保存的记忆目前无法读取。\n</memory>\n\n（演示内容）',
    text: '',
  },
].map((d: Def) => ({ ...d, text: d.text || d.base || '' }));

const delay = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

export class MockPrompts {
  private texts = new Map<string, string>();

  constructor() {
    this.reset();
  }

  reset() {
    this.texts.clear();
    for (const d of DEFS) this.texts.set(d.id, d.text);
  }

  private view(d: Def): PromptItem {
    const text = this.texts.get(d.id) ?? d.text;
    return {
      id: d.id,
      file: d.file,
      text,
      variables: { required: [...d.required], optional: [...d.optional] },
      modified: d.base !== undefined && text !== d.base,
      restorable: d.base !== undefined,
    };
  }

  items(): PromptItem[] {
    return DEFS.map((d) => this.view(d));
  }

  async read(): Promise<PromptsResponse> {
    await delay(200);
    if (devUi.get().settingsRead === 'fail') throw new ApiError('请求失败（HTTP 404）', 404);
    return { prompts: this.items() };
  }

  /** 保存：几种结果由演示面板里「保存的结果」定。成功时推 prompts 事件（真实的服务在响应之前推） */
  async save(id: string, text: string, onChange: (item: PromptItem) => void): Promise<PromptItem> {
    await delay(420);
    const mode = devUi.get().settingsSave;
    if (mode === 'fail') throw new ApiError('与核心服务的连接中断', 0);
    const def = DEFS.find((d) => d.id === id);
    if (!def) throw new ApiError('没有这个提示词', 404);
    if (mode === 'reject') {
      const problems: PromptProblem[] = [
        { code: 'unknown', variables: ['demo'], text: '存在未知的变量 {{demo}}' },
      ];
      throw new ApiError('提示词有误', 400, problems);
    }
    const t = text.trim();
    const checks = checkPrompt(id, t, { required: def.required, optional: def.optional });
    if (checks.length) {
      throw new ApiError(
        '提示词有误',
        400,
        checks.map((c) => ({ ...c, text: checkText(c) })) as PromptProblem[],
      );
    }
    if (t !== this.texts.get(id)) {
      this.texts.set(id, t);
      onChange(this.view(def));
    }
    return this.view(def);
  }

  /** 恢复默认内容：几种结果由演示面板里「保存的结果」定。不能恢复的（人设）409，本来就没改过的什么都不做 */
  async restore(id: string, onChange: (item: PromptItem) => void): Promise<PromptItem> {
    await delay(420);
    const mode = devUi.get().settingsSave;
    if (mode === 'fail') throw new ApiError('与核心服务的连接中断', 0);
    const def = DEFS.find((d) => d.id === id);
    if (!def) throw new ApiError('没有这个提示词', 404);
    if (def.base === undefined) throw new ApiError('这个提示词不能恢复默认内容', 409);
    if (mode === 'reject') throw new ApiError('这个提示词不能恢复默认内容', 409);
    if (this.texts.get(id) !== def.base) {
      this.texts.set(id, def.base);
      onChange(this.view(def));
    }
    return this.view(def);
  }

  /** 演示：另一个标签页保存了「摘要指令」（推 prompts 事件，不经过这一页的保存） */
  external(onChange: (item: PromptItem) => void) {
    const def = DEFS.find((d) => d.id === 'summary')!;
    const text = (this.texts.get(def.id) ?? '') + '\n（另一页追加了这一行）';
    this.texts.set(def.id, text);
    onChange(this.view(def));
  }
}
