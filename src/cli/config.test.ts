import { describe, expect, it } from 'vitest';
import { cliTokenPathOf } from '../shared/config.js';
import { cliTokenPath, parseConfig } from './config.js';

describe('CLI 的令牌文件（ADR-0034）', () => {
  it('和核心服务写的是同一个：数据目录（LUOLI_DB 所在目录）下的 cli-token，空的 LUOLI_DB 按没设', () => {
    for (const env of [
      {},
      { LUOLI_DB: '' },
      { LUOLI_DB: '/srv/luoli/main.db' },
      { LUOLI_DB: 'relative/dir/luoli.db' },
      { LUOLI_DB: 'luoli.db' },
      // 别的几个路径（web.db、文件目录）不影响它
      { LUOLI_DB: '/srv/a/luoli.db', LUOLI_WEB_DB: '/srv/b/web.db', LUOLI_FILES_DIR: '/x' },
    ]) {
      expect(cliTokenPath(env)).toBe(cliTokenPathOf(env));
      expect(parseConfig([], env)).toMatchObject({ config: { tokenPath: cliTokenPathOf(env) } });
    }
    expect(cliTokenPath({ LUOLI_DB: '/srv/luoli/main.db' })).toBe('/srv/luoli/cli-token');
  });
});
