import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../config.js';
import { readSettingsFile, removeStaleTemps, settingsFilePath, writeSettingsFile } from './file.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-file-'));
  dirs.push(dir);
  return dir;
}

const mode = (path: string) => statSync(path).mode & 0o777;

describe('设置文件的路径', () => {
  it('默认在数据库所在目录下；LUOLI_SETTINGS_FILE 改路径，空的按没设', () => {
    expect(settingsFilePath({})).toBe('data/settings.json');
    expect(settingsFilePath({ LUOLI_DB: '/srv/luoli/main.db' })).toBe('/srv/luoli/settings.json');
    expect(settingsFilePath({ LUOLI_SETTINGS_FILE: '/etc/luoli.json' })).toBe('/etc/luoli.json');
    expect(settingsFilePath({ LUOLI_SETTINGS_FILE: '' })).toBe('data/settings.json');
  });
});

describe('读设置文件', () => {
  it('不存在时是空的，不创建', () => {
    const dir = tempDir();
    const path = join(dir, 'settings.json');
    expect(readSettingsFile(path)).toEqual({ ok: true });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('是一个 JSON 对象时给出它（键和值另外检查）', () => {
    const path = join(tempDir(), 'settings.json');
    writeFileSync(path, '{"LUOLI_MAX_STEPS": "80", "LUOLI_FOO": 1}');
    expect(readSettingsFile(path)).toEqual({
      ok: true,
      content: { LUOLI_MAX_STEPS: '80', LUOLI_FOO: 1 },
    });
  });

  it('不是合法的 JSON、不是对象、读不了时各一句，不带文件里的内容', () => {
    const dir = tempDir();
    const path = join(dir, 'settings.json');
    for (const text of ['{"LUOLI_API_KEY": "sk-secret-value', '', 'sk-secret-value']) {
      writeFileSync(path, text);
      expect(readSettingsFile(path)).toEqual({ ok: false, problem: '不是合法的 JSON' });
    }
    for (const text of ['[]', 'null', '"sk-secret-value"', '42']) {
      writeFileSync(path, text);
      expect(readSettingsFile(path)).toEqual({ ok: false, problem: '须为一个 JSON 对象' });
    }

    // 是个目录
    const folder = join(dir, 'folder.json');
    mkdirSync(folder);
    const unreadable = readSettingsFile(folder);
    expect(unreadable.ok).toBe(false);
    expect(!unreadable.ok && unreadable.problem).toMatch(/^无法读取：.*EISDIR/);

    // 没有读权限（以 root 跑时读得了，跳过）
    if (process.getuid?.() !== 0) {
      writeFileSync(path, '{"LUOLI_API_KEY": "sk-secret-value"}');
      chmodSync(path, 0o000);
      const denied = readSettingsFile(path);
      expect(!denied.ok && denied.problem).toMatch(/^无法读取：.*EACCES/);
      expect(!denied.ok && denied.problem).not.toContain('sk-secret');
    }
  });
});

describe('读设置文件：BOM、崩溃留下的临时文件', () => {
  it('开头有 BOM（有的编辑器会加）时去掉再解析', () => {
    const path = join(tempDir(), 'settings.json');
    writeFileSync(path, '\uFEFF{"LUOLI_MAX_STEPS": "80"}');
    expect(readSettingsFile(path)).toEqual({ ok: true, content: { LUOLI_MAX_STEPS: '80' } });
  });

  it('清掉同目录下 .{设置文件名}.*.tmp 这个样子的临时文件，别的不动', () => {
    const dir = tempDir();
    const path = join(dir, 'settings.json');
    for (const name of [
      '.settings.json.1b2c3d.tmp',
      '.settings.json.old-uuid.tmp',
      'settings.json',
      '.settings.json.tmp',
      '.other.json.1b2c.tmp',
      'settings.json.1b2c.tmp',
      '.settings.json.1b2c.bak',
    ]) {
      writeFileSync(join(dir, name), '{"LUOLI_API_KEY": "sk-leftover"}');
    }

    removeStaleTemps(path);

    expect(readdirSync(dir).sort()).toEqual(
      [
        'settings.json',
        '.settings.json.tmp',
        '.other.json.1b2c.tmp',
        'settings.json.1b2c.tmp',
        '.settings.json.1b2c.bak',
      ].sort(),
    );
    // 目录不存在时不出错
    expect(() => removeStaleTemps(join(dir, 'none', 'settings.json'))).not.toThrow();
  });

  it('启动时（loadServerConfig）先清临时文件再读', () => {
    const dir = tempDir();
    writeFileSync(join(dir, '.settings.json.abc.tmp'), '{}');
    writeFileSync(join(dir, 'settings.json'), '{"LUOLI_NAME": "文件里的"}');

    const result = loadServerConfig({
      LUOLI_BASE_URL: 'https://api.example.com/v1',
      LUOLI_MODEL: 'm',
      LUOLI_DB: join(dir, 'luoli.db'),
    });

    expect(result.ok && result.settings.values().LUOLI_NAME).toBe('文件里的');
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });
});

describe('写设置文件', () => {
  it('写了再读回来相同；键照表里的次序，两个空格缩进、结尾一个换行；权限 0600；临时文件不留下', async () => {
    const dir = tempDir();
    const path = join(dir, 'settings.json');
    const values = {
      LUOLI_TELEGRAM_RICH: 'off',
      LUOLI_API_KEY: 'sk-1',
      LUOLI_NAME: '小璃',
      LUOLI_TELEGRAM_CHATS: '',
    };

    await writeSettingsFile(path, values);

    expect(readFileSync(path, 'utf8')).toBe(
      [
        '{',
        '  "LUOLI_NAME": "小璃",',
        '  "LUOLI_API_KEY": "sk-1",',
        '  "LUOLI_TELEGRAM_CHATS": "",',
        '  "LUOLI_TELEGRAM_RICH": "off"',
        '}',
        '',
      ].join('\n'),
    );
    expect(readSettingsFile(path)).toEqual({ ok: true, content: values });
    expect(mode(path)).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('空对象也照写；原来的文件权限更宽时写完也是 0600；目录不存在时创建', async () => {
    const dir = tempDir();
    const path = join(dir, 'settings.json');
    writeFileSync(path, '{"LUOLI_NAME": "旧的"}');
    chmodSync(path, 0o644);

    await writeSettingsFile(path, {});
    expect(readFileSync(path, 'utf8')).toBe('{}\n');
    expect(mode(path)).toBe(0o600);

    const nested = join(dir, 'a', 'b', 'settings.json');
    await writeSettingsFile(nested, { LUOLI_MAX_STEPS: '80' });
    expect(readSettingsFile(nested)).toEqual({ ok: true, content: { LUOLI_MAX_STEPS: '80' } });
    expect(mode(nested)).toBe(0o600);
  });

  it('写失败时抛错，临时文件不留下，原来的不动', async () => {
    const dir = tempDir();
    // 改名失败：路径是一个有东西的目录
    const folder = join(dir, 'settings.json');
    mkdirSync(folder);
    writeFileSync(join(folder, 'keep'), 'x');
    await expect(writeSettingsFile(folder, { LUOLI_NAME: '新的' })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['settings.json']);
    expect(readdirSync(folder)).toEqual(['keep']);

    // 建临时文件失败：目录不能写（以 root 跑时写得了，跳过）
    if (process.getuid?.() !== 0) {
      const locked = tempDir();
      const path = join(locked, 'settings.json');
      writeFileSync(path, '{"LUOLI_NAME": "旧的"}\n');
      chmodSync(locked, 0o500);
      await expect(writeSettingsFile(path, { LUOLI_NAME: '新的' })).rejects.toThrow();
      expect(readFileSync(path, 'utf8')).toBe('{"LUOLI_NAME": "旧的"}\n');
      expect(readdirSync(locked)).toEqual(['settings.json']);
    }
  });
});
