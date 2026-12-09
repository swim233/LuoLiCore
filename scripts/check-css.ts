/* pnpm lint 里 eslint 之后跑的样式检查：查 src/web/styles/、packages/ui/src/、packages/ui/showcase/ 下的 .css，
   字号、字重、圆角、间距只能用刻度里的值（判断逻辑在 css-check.ts）。现有不合的记在 css-baseline.json（基线清单）：
   不许比清单多，某一条比清单少了也算不过；清单里每一条都要有 note，写为什么清不掉。
   参数 --update：重写清单。已有清单时只许变小（多出条目、某条处数变多就拒绝），第一次生成（没有清单）照现状写。 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkCss,
  compareBaseline,
  formatComparison,
  formatUnexplained,
  parseBaseline,
  planUpdate,
  serializeBaseline,
  unexplained,
} from './css-check.js';
import type { Violation } from './css-check.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(root, 'scripts', 'css-baseline.json');
const roots = ['src/web/styles', 'packages/ui/src', 'packages/ui/showcase'];

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...cssFiles(rel));
    else if (e.name.endsWith('.css')) out.push(rel);
  }
  return out;
}

const violations: Violation[] = roots
  .flatMap(cssFiles)
  .sort()
  .flatMap((file) => checkCss(file, readFileSync(join(root, file), 'utf8')));

const old = existsSync(baselinePath) ? parseBaseline(readFileSync(baselinePath, 'utf8')) : null;

if (process.argv.includes('--update')) {
  const plan = planUpdate(violations, old);
  if (!plan.entries) {
    console.error('清单只许变小，下面这些是新增的，先改样式：');
    for (const e of plan.additions)
      console.error(`${e.file}: ${e.prop}: ${e.value}（现有 ${e.count} 处）`);
    process.exit(1);
  }
  writeFileSync(baselinePath, serializeBaseline(plan.entries));
  const n = plan.entries.reduce((sum, e) => sum + e.count, 0);
  console.log(`已重写 ${relative(root, baselinePath)}：${plan.entries.length} 条，共 ${n} 处`);
} else {
  const errors = [
    ...formatComparison(compareBaseline(violations, old ?? [])),
    ...formatUnexplained(unexplained(old ?? [])),
  ];
  if (errors.length) {
    console.error(errors.join('\n'));
    console.error(`\n样式检查没过：${errors.length} 处`);
    process.exit(1);
  }
}
