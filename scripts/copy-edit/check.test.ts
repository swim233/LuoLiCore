import { expect, it } from 'vitest';
import { parseErrors } from './check.js';

it('从 tsc 的输出里取出每一处错的文件、行号、说明；补充的几行不要', () => {
  const out = [
    "src/web/a.tsx(12,3): error TS2322: Type 'string' is not assignable to type 'number'.",
    "  The expected type comes from property 'n' which is declared here",
    "packages/ui/src/b(1).ts(4,1): error TS1005: ';' expected.",
    '',
  ].join('\n');
  expect(parseErrors(out)).toEqual([
    {
      file: 'src/web/a.tsx',
      line: 12,
      message: "Type 'string' is not assignable to type 'number'.",
    },
    { file: 'packages/ui/src/b(1).ts', line: 4, message: "';' expected." },
  ]);
});
