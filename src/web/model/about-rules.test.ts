import { describe, expect, it } from 'vitest';
import { rowMark } from './about-rules';

/* 设置中栏上点开才能改的几行（如唤醒词）：名称后面的记号 */

describe('rowMark', () => {
  const name = 'LUOLI_WAKE_WORDS';

  it('没存进去（核心服务没收、没响应、面板自己先查没过）：未保存', () => {
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'failed' } } }, name)).toBe('unsaved');
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'rejected' } } }, name)).toBe('unsaved');
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'words' } } }, name)).toBe('unsaved');
  });
});
