import { describe, expect, it } from 'vitest';
import { splitUrlTail } from './url';

describe('splitUrlTail', () => {
  it('把网址末尾的标点分出来', () => {
    expect(splitUrlTail('https://a.com/x.')).toEqual(['https://a.com/x', '.']);
    expect(splitUrlTail('https://a.com/x?q=1,')).toEqual(['https://a.com/x?q=1', ',']);
    expect(splitUrlTail('example.com!?')).toEqual(['example.com', '!?']);
    expect(splitUrlTail('https://a.com/x**')).toEqual(['https://a.com/x', '**']);
  });
});
