import { describe, expect, it } from 'vitest';
import { keepPlace, placeOf } from './term-memory';

const lines = [{ id: 'a' }, { id: 'stats' }, { id: 'b' }, { id: 'c' }];
const items = lines.filter((l) => l.id !== 'stats');

describe('终端往上翻着时记下的位置', () => {
  it('卡片和整页各记各的；贴着底的不记', () => {
    keepPlace('full', 'k', { id: 'a', off: 3 });
    keepPlace('card', 'k', { id: 'b', off: -2 });
    expect(placeOf('full', 'k', items, lines)).toEqual({ id: 'a', off: 3 });
    expect(placeOf('card', 'k', items, lines)).toEqual({ id: 'b', off: -2 });
    keepPlace('card', 'k', null);
    expect(placeOf('card', 'k', items, lines)).toBeNull();
  });

  it('记着的行这边不写时用它后面的一行；这一行不在了就当没记过', () => {
    keepPlace('full', 'k', { id: 'stats', off: 5 });
    expect(placeOf('full', 'k', items, lines)).toEqual({ id: 'b', off: 5 });
    expect(placeOf('full', 'k', [{ id: 'x' }], [{ id: 'x' }])).toBeNull();
  });
});
