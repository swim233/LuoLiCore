import { describe, expect, it } from 'vitest';
import { hasMaskMark, maskUrl, urlSecretsOf } from './mask-url.js';

// 抹掉地址里的凭据（ADR-0034）

describe('maskUrl', () => {
  it('用户名、密码换成 ***；只有其中一样的只抹那一样', () => {
    expect(maskUrl('https://user:pass@api.example.com/v1')).toBe(
      'https://***:***@api.example.com/v1',
    );
    expect(maskUrl('https://user@api.example.com/v1')).toBe('https://***@api.example.com/v1');
    expect(maskUrl('https://:pass@api.example.com/v1')).toBe('https://:***@api.example.com/v1');
  });

  it('查询参数的每个值换成 ***，参数名、次序留着；没有 = 的整项当成值；空的值、片段不动', () => {
    expect(maskUrl('https://api.example.com/v1?api-key=abc&region=us&flag&empty=#top')).toBe(
      'https://api.example.com/v1?api-key=***&region=***&***&empty=#top',
    );
    expect(maskUrl('https://api.example.com/v1?sk-bare-key')).toBe(
      'https://api.example.com/v1?***',
    );
    expect(maskUrl('https://u:p@api.example.com/?key=a%20b')).toBe(
      'https://***:***@api.example.com/?key=***',
    );
  });

  it('没有可抹的照原样（不经规整，末尾不补 /、大小写不变）；不是合法地址的照原样', () => {
    for (const value of [
      'https://API.example.com',
      'http://127.0.0.1:8080/v1',
      'https://api.example.com/v1?',
      'https://api.example.com/v1?empty=',
      'not a url',
      'api.example.com/v1?key=abc',
      '',
    ]) {
      expect(maskUrl(value)).toBe(value);
    }
  });

  it('抹过的再抹一次不变', () => {
    const once = maskUrl('https://user:pass@api.example.com/v1?key=abc');
    expect(maskUrl(once)).toBe(once);
  });
});

describe('hasMaskMark', () => {
  it('用户名、密码、某个查询值正好是 *** 时为真', () => {
    expect(hasMaskMark('https://***:***@other.example.com/v1')).toBe(true);
    expect(hasMaskMark('https://user:***@api.example.com/v1')).toBe(true);
    expect(hasMaskMark('https://api.example.com/v1?a=1&key=***')).toBe(true);
    expect(hasMaskMark('https://api.example.com/v1?***')).toBe(true);
  });

  it('别的不算：没有 ***、*** 只是一部分、在路径里、参数名是 ***、不是合法地址', () => {
    for (const value of [
      'https://user:pass@api.example.com/v1?key=abc',
      'https://user:pass***@api.example.com/v1',
      'https://api.example.com/***/v1',
      'https://api.example.com/v1?***=1',
      'not a url ***',
    ]) {
      expect(hasMaskMark(value)).toBe(false);
    }
  });
});

describe('urlSecretsOf', () => {
  it('有可抹的：整段原地址（连同规整的写法）、够长的用户名、密码、查询值（原样的和解开编码的）', () => {
    expect(
      urlSecretsOf(
        'https://long-user:p%40ss-word-1@API.example.com?key=sk-0123456789&mode=chat&sk-bare-key',
      ),
    ).toEqual([
      'https://long-user:p%40ss-word-1@API.example.com?key=sk-0123456789&mode=chat&sk-bare-key',
      'https://long-user:p%40ss-word-1@api.example.com/?key=sk-0123456789&mode=chat&sk-bare-key',
      'long-user',
      'p%40ss-word-1',
      'p@ss-word-1',
      'sk-0123456789',
      'sk-bare-key',
    ]);
  });

  it('短于 8 个字符的单个值不单独记（整段地址照记）', () => {
    expect(urlSecretsOf('https://u:pw@api.example.com/v1?mode=chat')).toEqual([
      'https://u:pw@api.example.com/v1?mode=chat',
    ]);
  });

  it('没有可抹的、不是合法地址的、没有值的：什么都不记', () => {
    for (const value of [
      'https://api.example.com/v1',
      'https://api.example.com/v1?empty=',
      'not a url sk-0123456789',
      '',
      undefined,
    ]) {
      expect(urlSecretsOf(value)).toEqual([]);
    }
  });
});
