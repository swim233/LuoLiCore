/* 文案编辑器：扫描哪些文件。直接看磁盘，不看 git；符号链接不跟。 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const isTest = (f: string) => /\.test\.[^/]*$|(^|\/)test-[^/]*$/.test(f);

/** 仓库里几个目录下的 .ts、.tsx（不含 .d.ts、node_modules），写成相对仓库根的路径 */
function codeIn(root: string, ...dirs: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(join(root, dir))) return;
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory() && e.name !== 'node_modules') walk(rel);
      else if (e.isFile() && /(?<!\.d)\.tsx?$/.test(e.name)) out.push(rel);
    }
  };
  dirs.forEach(walk);
  return out.sort();
}

/** 能在编辑器里改的文件 */
export const editable = (root: string): string[] =>
  codeIn(root, 'src/web', 'packages/ui/src').filter(
    (f) => !f.startsWith('src/web/dev/') && !/\.test\./.test(f),
  );

/** 核心服务那一边的代码 */
export const serviceCode = (root: string): string[] =>
  codeIn(root, 'src/server', 'src/core', 'src/shared', 'src/telegram', 'plugins').filter(
    (f) => !isTest(f),
  );

/** 面板和组件库的测试 */
export const webTests = (root: string): string[] =>
  codeIn(root, 'src/web', 'packages/ui').filter((f) => /\.test\./.test(f));
