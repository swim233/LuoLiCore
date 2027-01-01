import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

// 启动失败的收尾在各样东西建好之前就可能用到，只有真的启动一次才看得出，所以另起一个进程（带 tsx）。目录、环境变量都是临时的，
// 在占住端口之前就退出

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('主库无法打开：终端以这一句提示结束，后面没有别的报错，退出码 1', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'luoli-main-'));
  temps.push(cwd);
  mkdirSync(join(cwd, 'data'));
  writeFileSync(join(cwd, 'data/luoli.db'), '不是数据库'.repeat(200));
  writeFileSync(join(cwd, 'persona.md'), '测试用');

  const { code, stderr } = await new Promise<{ code: unknown; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(new URL('./main.ts', import.meta.url)),
      ],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../tsconfig.json', import.meta.url)),
          LUOLI_DB: join(cwd, 'data/luoli.db'),
          LUOLI_PROMPT: join(cwd, 'persona.md'),
          LUOLI_SETTINGS_FILE: join(cwd, 'data/settings.json'),
          LUOLI_BASE_URL: 'http://127.0.0.1:9',
          LUOLI_MODEL: 'fake',
          LUOLI_API_KEY: 'sk-fake',
        },
      },
      (error, _stdout, stderr) => resolve({ code: error?.code, stderr }),
    );
  });

  expect(stderr.trim().split('\n').at(-1)).toMatch(/^打开数据库失败/);
  expect(code).toBe(1);
});
