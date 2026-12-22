import { describe, expect, it } from 'vitest';
import type { PromptItem } from '../../server/types';
import {
  MAX_PROMPT_BODY,
  checkPrompt,
  checkText,
  isPromptDraft,
  promptOrigin,
  promptTooLong,
  savedNote,
  savedToast,
  usedVariables,
  variableHint,
} from './prompts-rules';

/* 提示词的纯逻辑：正文里的变量、保存之前的检查（和核心服务同一条规矩）、红字、变量那一行的说明、哪份编辑算草稿 */

const vars = (required: string[], optional: string[] = []) => ({ required, optional });

describe('usedVariables', () => {
  it('照出现的先后，不重复；带空格的整个算一个变量名', () => {
    expect(usedVariables('{{a}} 和 {{b}}，再来 {{a}}、{{ c }}')).toEqual(['a', 'b', ' c ']);
  });
  it('不跨行，没闭合的不算', () => {
    expect(usedVariables('{{a\n}} {{b')).toEqual([]);
  });
});

describe('checkPrompt', () => {
  it('内容是空的（去掉空白以后）只报这一条', () => {
    expect(checkPrompt('summary', ' \n ', vars(['scope']))).toEqual([{ code: 'empty' }]);
    expect(checkPrompt('persona', '', vars([]))).toEqual([{ code: 'empty' }]);
  });
  it('缺必需的变量、有不认识的变量：先报缺少的（照清单的次序），再报不认识的（照出现的先后）', () => {
    expect(checkPrompt('summary', '{{x}} {{z}} {{y}}', vars(['a', 'b'], ['c']))).toEqual([
      { code: 'missing', variables: ['a', 'b'] },
      { code: 'unknown', variables: ['x', 'z', 'y'] },
    ]);
  });
  it('可选的变量可以不用，也可以用', () => {
    expect(checkPrompt('summary', '{{scope}}', vars(['scope'], ['maxChars']))).toEqual([]);
    expect(checkPrompt('summary', '{{scope}} {{maxChars}}', vars(['scope'], ['maxChars']))).toEqual(
      [],
    );
  });
  it('带空格的写法名字不对，算不认识（同时缺必需的）', () => {
    expect(checkPrompt('conversation', '{{ title }}', vars(['title']))).toEqual([
      { code: 'missing', variables: ['title'] },
      { code: 'unknown', variables: [' title '] },
    ]);
  });
  it('人设不查变量', () => {
    expect(checkPrompt('persona', '随便写 {{x}}', vars([]))).toEqual([]);
  });
});

describe('checkText', () => {
  it('红字的写法', () => {
    expect(checkText({ code: 'empty' })).toBe('内容不能为空');
    expect(checkText({ code: 'missing', variables: ['a', 'b'] })).toBe(
      '缺少必需的变量 {{a}}、{{b}}',
    );
    expect(checkText({ code: 'unknown', variables: ['x'] })).toBe('存在未知的变量 {{x}}');
  });
});

describe('variableHint', () => {
  it('全是必需的照定稿；有可选的把可选的写出来', () => {
    expect(variableHint(vars(['a', 'b']))).toBe('均为必需，点击插入。');
    expect(variableHint(vars(['scope'], ['maxChars']))).toBe(
      '{{maxChars}} 为可选，其余为必需，点击插入。',
    );
    expect(variableHint(vars(['a'], ['x', 'y']))).toBe(
      '{{x}}、{{y}} 为可选，其余为必需，点击插入。',
    );
  });
});

describe('isPromptDraft', () => {
  const item = { id: 'cleared', text: '已清空 {{time}}' } as PromptItem;
  it('整理（去掉首尾空白）以后和现在生效的一样就不算草稿', () => {
    expect(isPromptDraft(item, '已清空 {{time}}')).toBe(false);
    expect(isPromptDraft(item, '\n已清空 {{time}}  \n')).toBe(false);
    expect(isPromptDraft(item, '已清空 {{time}}。')).toBe(true);
  });
});

describe('内容太长（请求体超过 256 KB）', () => {
  // 请求体是 {"text":"…"}：除了正文多 11 个字节
  const overhead = '{"text":""}'.length;
  it('按请求体的字节数算：英文一个字节，汉字三个，换行写成 \\n 两个', () => {
    expect(promptTooLong('a'.repeat(MAX_PROMPT_BODY - overhead))).toBe(false);
    expect(promptTooLong('a'.repeat(MAX_PROMPT_BODY - overhead + 1))).toBe(true);
    const han = Math.floor((MAX_PROMPT_BODY - overhead) / 3);
    expect(promptTooLong('字'.repeat(han))).toBe(false);
    expect(promptTooLong('字'.repeat(han + 1))).toBe(true);
    const lines = Math.floor((MAX_PROMPT_BODY - overhead) / 2);
    expect(promptTooLong('x' + '\n'.repeat(lines - 1) + 'x')).toBe(false);
    expect(promptTooLong('x' + '\n'.repeat(lines + 1) + 'x')).toBe(true);
  });
  it('量的是送出去的（去掉首尾空白以后的）', () => {
    expect(promptTooLong(' '.repeat(MAX_PROMPT_BODY) + 'a' + ' '.repeat(10))).toBe(false);
  });
  it('检查里多一条，变量的问题照旧在前面；内容是空的只报空；人设也查长度', () => {
    const long = 'x'.repeat(MAX_PROMPT_BODY);
    expect(checkPrompt('cleared', long, vars(['time']))).toEqual([
      { code: 'missing', variables: ['time'] },
      { code: 'too-long' },
    ]);
    expect(checkPrompt('persona', long, vars([]))).toEqual([{ code: 'too-long' }]);
    expect(checkPrompt('persona', 'ok', vars([]))).toEqual([]);
  });
  it('红字', () => {
    expect(checkText({ code: 'too-long' })).toBe('内容过长');
  });
});

describe('promptOrigin', () => {
  it('不能恢复默认的（设了 LUOLI_PROMPT 的人设）是人设文件，不管改没改过', () => {
    expect(promptOrigin({ modified: false, restorable: false })).toBe('人设文件');
    expect(promptOrigin({ modified: true, restorable: false })).toBe('人设文件');
  });
  it('能恢复的：改过的是在面板中修改，没改过的是默认内容', () => {
    expect(promptOrigin({ modified: true, restorable: true })).toBe('在面板中修改');
    expect(promptOrigin({ modified: false, restorable: true })).toBe('默认内容');
  });
});

describe('保存以后从什么时候起生效', () => {
  it('合并用的两份（合并的指令、合并请求里的记忆）只在合并时读：自下一次合并起生效', () => {
    for (const id of ['memory-merge', 'memory-merge-input']) {
      expect(savedNote(id)).toBe('保存后，自下一次合并起生效');
      expect(savedToast(id)).toBe('已保存，自下一次合并起生效');
    }
  });
  it('worker 用的两份（指令、交给它的工作）只在分派时读：自下一次分派起生效', () => {
    for (const id of ['worker', 'worker-input']) {
      expect(savedNote(id)).toBe('保存后，自下一次分派起生效');
      expect(savedToast(id)).toBe('已保存，自下一次分派起生效');
    }
  });
  it('别的提示词照旧', () => {
    for (const id of ['persona', 'summary', 'memory-digest']) {
      expect(savedNote(id)).toBe('保存后，自下一次回复或摘要起生效');
      expect(savedToast(id)).toBe('已保存，自下一次回复起生效');
    }
  });
});
