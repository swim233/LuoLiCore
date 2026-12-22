import { describe, expect, it } from 'vitest';
import { errorReport } from './error-report';

const COMPONENTS = `
    at Timeline (http://panel.example.test:7310/assets/index-abc.js?token=sk-live-0000:12:345)
    at div
    at DeskCard (http://panel.example.test:7310/assets/index-abc.js:9:8)`;

/** 整段里不能出现的数据 */
const clean = (report: string, ...secrets: string[]) => {
  for (const s of [...secrets, 'example.test', 'sk-live-0000', 'token=']) {
    expect(report).not.toContain(s);
  }
};
const first = (report: string) => report.split('\n')[0];

describe('复制的错误信息', () => {
  it('解析出错引到的正文不带，多行的话整段去掉', () => {
    let thrown: unknown;
    try {
      JSON.parse('{"text":\n今晚八点老地方见\n    at 暗号 (九号楼)');
    } catch (e) {
      thrown = e;
    }
    const report = errorReport(thrown, COMPONENTS);
    expect(first(report)).toBe('SyntaxError');
    clean(report, '今晚', '八点', '暗号', '九号楼', '{"text"');
  });

  it('调用位置留函数名、路径、行列，去掉域名和查询串', () => {
    const e = new SyntaxError('第一行正文\n第二行正文');
    e.stack = `SyntaxError: ${e.message}
    at JSON.parse (<anonymous>)
    at handlers.<computed> [as hunter2] (http://panel.example.test/assets/index-abc.js:7:8)
    at async load (http://panel.example.test:7310/assets/index-abc.js?v=sk-live-0000:3:14)
    at http://panel.example.test:7310/assets/index-abc.js:5:6`;
    expect(errorReport(e, '')).toBe(
      [
        'SyntaxError',
        '    at JSON.parse',
        '    at handlers.<computed> (/assets/index-abc.js:7:8)',
        '    at async load (/assets/index-abc.js:3:14)',
        '    at /assets/index-abc.js:5:6',
        '组件位置：',
      ].join('\n'),
    );
  });

  it('话里长得像调用位置的行不当成位置', () => {
    const report = errorReport(
      new SyntaxError('坏的内容\n    at hunter2\n    at secretName (http://a/b.js:1:2)'),
      '',
    );
    clean(report, 'hunter2', 'secretName', '坏的内容');
  });

  it('自定义的报错只写类型，名字不像类型名时写 Error', () => {
    class KeyError extends Error {
      override name = 'KeyError';
    }
    const report = errorReport(new KeyError('密钥 sk-proj-abcdef123456 无效'), COMPONENTS);
    expect(first(report)).toBe('KeyError');
    clean(report, 'sk-proj', '无效');
    const renamed = new Error('x');
    renamed.name = 'sk-proj-abcdef123456';
    clean(errorReport(renamed, ''), 'sk-proj');
  });

  it('地址解析失败的话不带地址', () => {
    const report = errorReport(
      new TypeError('Failed to parse URL from http://user:pw@host.internal/a?key=sk-1'),
      COMPONENTS,
    );
    expect(first(report)).toBe('TypeError');
    clean(report, 'host.internal', 'sk-1', 'user:pw', 'Failed');
  });

  it('读不到属性照样带，组件位置只留路径', () => {
    let thrown: unknown;
    try {
      (undefined as unknown as { y: number }).y.toFixed();
    } catch (e) {
      thrown = e;
    }
    const report = errorReport(thrown, COMPONENTS);
    expect(first(report)).toBe("TypeError: Cannot read properties of undefined (reading 'y')");
    expect(report).toContain(
      '组件位置：\n    at Timeline (/assets/index-abc.js:12:345)\n    at div',
    );
    clean(report);
  });

  it('属性名像数据时不带', () => {
    for (const key of ['小明', '123456789', 'sk-abc', 'u8f3a9c', 'a'.repeat(40)]) {
      const report = errorReport(
        new TypeError(`Cannot read properties of undefined (reading '${key}')`),
        '',
      );
      expect(first(report)).toBe('TypeError: Cannot read properties of undefined');
    }
  });

  it('不是函数只留这件事，不带主语', () => {
    const report = errorReport(new TypeError('hunter2 is not a function'), '');
    expect(first(report)).toBe('TypeError: … is not a function');
    clean(report, 'hunter2');
  });

  it('没有定义照样带', () => {
    expect(first(errorReport(new ReferenceError('total is not defined'), ''))).toBe(
      'ReferenceError: total is not defined',
    );
  });

  it('压缩过的 React 报错只带编号', () => {
    const report = errorReport(
      new Error(
        'Minified React error #31; visit https://react.dev/errors/31?args[]=%E7%A7%98%E5%AF%86 for the full message',
      ),
      COMPONENTS,
    );
    expect(first(report)).toBe('Error: Minified React error #31');
    clean(report, 'args', '%E7');
  });

  it('抛的不是 Error 时只写类型', () => {
    for (const [value, type] of [
      ['密码是 hunter2', 'string'],
      [{ token: 'hunter2' }, 'object'],
      [null, 'null'],
    ] as const) {
      const report = errorReport(value, '');
      expect(first(report)).toBe(`抛出的值类型：${type}`);
      clean(report, 'hunter2');
    }
  });

  it('cause 链上的一样处理', () => {
    const report = errorReport(
      new Error('保存「周末计划」失败', {
        cause: new TypeError("Cannot read properties of null (reading 'id')", {
          cause: '原文是 hunter2',
        }),
      }),
      '',
    );
    clean(report, '周末计划', 'hunter2');
    expect(report).toContain("\n原因：TypeError: Cannot read properties of null (reading 'id')\n");
    expect(report).toContain('\n原因：抛出的值类型：string\n');
  });

  it('抛出以后话被改过，位置一行都不带', () => {
    const e = new SyntaxError('原来的正文');
    void e.stack;
    e.message = '改过的';
    const report = errorReport(e, '');
    expect(report).toBe('SyntaxError\n组件位置：');
  });

  it('只有 TypeError、ReferenceError 的话带', () => {
    expect(first(errorReport(new Error('hunter2 is not defined'), ''))).toBe('Error');
    expect(first(errorReport(new SyntaxError('x is not a function'), ''))).toBe('SyntaxError');
  });

  it('话被清空、改短，或 stack 被改过，位置一行都不带', () => {
    for (const change of [
      (e: Error) => (e.message = ''),
      (e: Error) => (e.message = '开头'),
      (e: Error) => (e.stack = '改写的正文\n    at hunter2 (http://a/b.js:1:2)'),
      (e: Error) =>
        (e.stack = `SyntaxError: ${e.message}\n后面又接的正文\n    at http://a/b.js:1:2`),
    ]) {
      const e = new SyntaxError('开头\n    at hunter2\n剩下的正文');
      void e.stack;
      change(e);
      expect(errorReport(e, '')).toBe('SyntaxError\n组件位置：');
    }
  });

  it('没有话的、子类构造后改名的，位置照样带', () => {
    class KeyError extends Error {
      override name = 'KeyError';
    }
    for (const message of ['', '密钥无效']) {
      const e = new KeyError(message);
      /* 浏览器里 stack 开头是构造时的类型名 */
      e.stack = `Error${message && `: ${message}`}\n    at http://a/b.js:1:2`;
      expect(errorReport(e, '')).toBe('KeyError\n    at /b.js:1:2\n组件位置：');
    }
  });

  it('stack 里只有名字的行不带，组件位置里的带', () => {
    const e = new SyntaxError('x');
    e.stack = 'SyntaxError: x\n    at hunter2';
    expect(errorReport(e, '\n    at div')).toBe('SyntaxError\n组件位置：\n    at div');
  });

  it('cause 链有上限', () => {
    const e = new Error('a');
    e.cause = e;
    expect(errorReport(e, '').match(/原因：/g)).toHaveLength(5);
  });

  it('读 stack、cause 时抛错，退成只写类型', () => {
    for (const key of ['stack', 'cause']) {
      const e = new TypeError('正文');
      Object.defineProperty(e, key, {
        get: () => {
          throw new Error('又抛');
        },
      });
      expect(errorReport(e, '\n    at div')).toBe('TypeError\n组件位置：\n    at div');
    }
  });
});
