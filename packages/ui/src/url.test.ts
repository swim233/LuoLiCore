import { describe, expect, it } from 'vitest';
import { splitUrlTail } from './url';

describe('splitUrlTail', () => {
  it('把网址末尾的标点分出来', () => {
    expect(splitUrlTail('https://a.com/x.')).toEqual(['https://a.com/x', '.']);
    expect(splitUrlTail('https://a.com/x?q=1,')).toEqual(['https://a.com/x?q=1', ',']);
    expect(splitUrlTail('example.com!?')).toEqual(['example.com', '!?']);
    expect(splitUrlTail('https://a.com/x**')).toEqual(['https://a.com/x', '**']);
  });

  it('网址里面的标点不动，没有标点原样返回', () => {
    expect(splitUrlTail('https://a.com/x.html')).toEqual(['https://a.com/x.html', '']);
    expect(splitUrlTail('https://a.com/a_b')).toEqual(['https://a.com/a_b', '']);
  });
});
