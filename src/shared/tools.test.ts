import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool } from '../core/index.js';
import { setupTools } from './tools.js';
import { recordingLogger } from '../core/test-kit.js';

function recording() {
  const lines: string[] = [];
  return { ...recordingLogger(), lines, report: (line: string) => lines.push(line) };
}

const tool = (name: string, env?: string[]) =>
  defineTool({ name, description: name, input: z.object({}), env, execute: () => 'ok' });

describe('启动时装配工具清单', () => {
  it('缺环境变量的不装：各提示一行、记一条 tools.skipped（不记变量的值）；装上的记 tools.installed', () => {
    const { logger, entries, lines, report } = recording();

    const result = setupTools(
      [
        tool('dice'),
        tool('search', ['LUOLI_TEST_KEY', 'LUOLI_TEST_URL']),
        tool('mail', ['LUOLI_TEST_MAIL']),
      ],
      { LUOLI_TEST_KEY: '机密-值-3c9d', LUOLI_TEST_URL: '' },
      { logger, report },
    );

    expect(result.ok && result.tools.map((t) => t.definition.name)).toEqual(['dice']);
    expect(result.ok && result.skipped).toEqual([
      { name: 'search', missing: ['LUOLI_TEST_URL'] },
      { name: 'mail', missing: ['LUOLI_TEST_MAIL'] },
    ]);
    expect(lines).toEqual([
      '工具 search 未安装：缺少凭据 LUOLI_TEST_URL',
      '工具 mail 未安装：缺少凭据 LUOLI_TEST_MAIL',
    ]);
    expect(entries).toEqual([
      {
        level: 'warn',
        msg: 'tools.skipped',
        fields: { tool: 'search', missing: ['LUOLI_TEST_URL'] },
      },
      {
        level: 'warn',
        msg: 'tools.skipped',
        fields: { tool: 'mail', missing: ['LUOLI_TEST_MAIL'] },
      },
      { level: 'info', msg: 'tools.installed', fields: { tools: ['dice'] } },
    ]);
    expect(JSON.stringify([entries, lines])).not.toContain('机密');
  });
});
