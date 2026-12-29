import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSecrets } from '../core/index.js';
import { createLogger } from './logger.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function logFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-logger-'));
  dirs.push(dir);
  return join(dir, 'luoli.log');
}

const linesOf = (dest: string) =>
  readFileSync(dest, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe('日志', () => {
  it('写盘前按此刻记着的秘密抹掉，含 JSON 转义后的写法；后来记下的从那以后也抹', () => {
    const dest = logFile();
    const secrets = createSecrets(['sk-old-"0123"']);
    const logger = createLogger({
      baseURL: () => 'http://a.test/v1',
      redact: secrets.redact,
      dest,
    });
    const error = 'old sk-old-"0123" new sk-new-456789';

    logger.error({ error }, 'before');
    secrets.add('sk-new-456789');
    logger.error({ error }, 'after');

    const [before, after] = linesOf(dest);
    expect(before!.error).toBe('old *** new sk-new-456789');
    expect(after!.error).toBe('old *** new ***');
  });
});
