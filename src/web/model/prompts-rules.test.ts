import { describe, expect, it } from 'vitest';
import { checkPrompt } from './prompts-rules';

/* 保存提示词之前面板先查一遍变量，和核心服务同一条规矩 */

const vars = (required: string[], optional: string[] = []) => ({ required, optional });

describe('checkPrompt', () => {
  it('缺必需的变量、有不认识的变量：先报缺少的（照清单的次序），再报不认识的（照出现的先后）', () => {
    expect(checkPrompt('summary', '{{x}} {{z}} {{y}}', vars(['a', 'b'], ['c']))).toEqual([
      { code: 'missing', variables: ['a', 'b'] },
      { code: 'unknown', variables: ['x', 'z', 'y'] },
    ]);
  });
  it('人设不查变量', () => {
    expect(checkPrompt('persona', '随便写 {{x}}', vars([]))).toEqual([]);
  });
});
