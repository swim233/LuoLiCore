import { describe, expect, it } from 'vitest';
import { calledTool, capsuleLine } from './capsule';

describe('胶囊里的那一句', () => {
  it('没写完的记号不露出来', () => {
    for (const part of ['带上 *', '带上 **', '带上 **暖宝宝', '带上 **暖宝宝*', '带上 `暖宝宝'])
      expect(capsuleLine(part, 'reply')).not.toMatch(/[*`]/);
    expect(capsuleLine('看 [指南](https://exa', 'reply')).toBe('看 指南');
  });
  it('想的那一行后面有工具行', () => {
    const think = { kind: 'think' };
    expect(calledTool([{ kind: 'tool' }, think], think)).toBe(false);
    expect(calledTool([think, { kind: 'tool' }], think)).toBe(true);
    expect(calledTool([think, { kind: 'luoli' }], think)).toBe(false);
  });
});
