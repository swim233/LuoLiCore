import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { replyFormats } from './settings/runtime.js';
import { testConfig } from './test-kit.js';

/* 回复的排版说明（ADR-0020）：核心服务按会话所在的平台给核心，Telegram 看富文本开关此刻开没开 */

it('按平台给：Telegram 随富文本开关变，网页、CLI 不看，别的平台没有', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-reply-format-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const { settings } = testConfig({ dir });
  const formatOf = replyFormats(settings);
  const all = () => ['telegram', 'web', 'cli', 'other'].map(formatOf);

  expect(all()).toEqual(['markdown-math', 'markdown', 'plain', undefined]);
  expect((await settings.update({ LUOLI_TELEGRAM_RICH: false })).ok).toBe(true);
  expect(all()).toEqual(['plain', 'markdown', 'plain', undefined]);
});
