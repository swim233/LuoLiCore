import { afterEach, describe, expect, it } from 'vitest';
import { editText, endComposing, moveText, startComposing } from './composing';
import type { Editable } from './composing';
import { textAfterFailure, textAfterSend } from './draftText';

const sent = (t: string) => textAfterSend(t, '原来的话');
const failed = (t: string) => textAfterFailure('原来的话', t);

afterEach(() => {
  endComposing([]);
});

describe('组词中改输入框里的字', () => {
  it('没在组词：当场改', () => {
    const d: Editable = { text: '原来的话接着说' };
    editText(d, sent);
    expect(d.text).toBe('接着说');
  });
  it('组词中不动，组完对最终的字套', () => {
    const d: Editable = { text: '原来的话ni' };
    startComposing();
    editText(d, sent);
    expect(d.text).toBe('原来的话ni');
    d.text = '原来的话你好';
    expect(endComposing([d])).toBe(true);
    expect(d.text).toBe('你好');
  });
  it('插在前面组的词同样只剩组出来的字', () => {
    const d: Editable = { text: 'ni原来的话' };
    startComposing();
    editText(d, sent);
    d.text = '你好原来的话';
    endComposing([d]);
    expect(d.text).toBe('你好');
  });
  it('攒下几次改动按先后套：发出去以后又没发成', () => {
    const d: Editable = { text: '原来的话ni' };
    startComposing();
    editText(d, sent);
    editText(d, failed);
    d.text = '原来的话你好';
    endComposing([d]);
    expect(d.text).toBe('原来的话\n你好');
  });
  it('草稿搬走时改动跟着走', () => {
    const from: Editable = { text: '原来的话ni' };
    const to: Editable = { text: '' };
    startComposing();
    editText(from, sent);
    moveText(from, to);
    to.text = '原来的话你';
    endComposing([from, to]);
    expect(to.text).toBe('你');
    expect(from.text).toBe('');
  });
  it('套过的改动清掉，下一次组词不再套一遍', () => {
    const d: Editable = { text: '第二句' };
    startComposing();
    editText(d, failed);
    endComposing([d]);
    startComposing();
    expect(endComposing([d])).toBe(false);
    expect(d.text).toBe('原来的话\n第二句');
  });
  it('草稿搬走以后旧草稿上不留改动', () => {
    const from: Editable = { text: '' };
    const to: Editable = { text: '' };
    startComposing();
    editText(from, failed);
    moveText(from, to);
    endComposing([from, to]);
    expect(from.text).toBe('');
    expect(to.text).toBe('原来的话');
  });
  it('结束以后不再推迟，没有改动时报告没改', () => {
    const d: Editable = { text: '原来的话' };
    startComposing();
    expect(endComposing([d])).toBe(false);
    editText(d, sent);
    expect(d.text).toBe('');
  });
});
