import { describe, expect, it } from 'vitest';
import { createSecrets } from './index.js';

describe('一份会变的秘密', () => {
  it('记下的都抹掉，含 JSON 转义后的写法；后来记下的从此也抹；空的不算', () => {
    const secrets = createSecrets(['sk-old-"quoted"', undefined, '']);
    const text = (key: string) => `原文 ${key}，转义 ${JSON.stringify(key).slice(1, -1)}`;

    expect(secrets.redact(text('sk-old-"quoted"'))).toBe('原文 ***，转义 ***');
    expect(secrets.redact(text('sk-new-0123'))).toContain('sk-new-0123');

    secrets.add('sk-new-0123');
    secrets.add('');
    secrets.add(undefined);
    expect(secrets.redact(text('sk-new-0123'))).toBe('原文 ***，转义 ***');
    // 只增不减：旧的照样抹
    expect(secrets.redact('sk-old-"quoted"')).toBe('***');
    // 什么都没有的文字不变
    expect(secrets.redact('普通的一句话')).toBe('普通的一句话');
  });

  it('一个秘密是另一个的一部分时，先整段替换长的', () => {
    const secrets = createSecrets(['abcdef']);
    secrets.add('abcdef-longer');

    expect(secrets.redact('x abcdef-longer y abcdef')).toBe('x *** y ***');
  });

  it('redact 可以单独传出去用，跟着后来记下的变', () => {
    const secrets = createSecrets();
    const { redact } = secrets;

    secrets.add('token-123456');
    expect(redact('token-123456')).toBe('***');
  });
});
