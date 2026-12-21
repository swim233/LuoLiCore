import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger, ToolError } from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import { ServiceError } from '../services/layer.js';
import { fakeService, tempDir } from '../services/test-services.js';
import { createServiceTools } from '../services/tools.js';
import { createMonitorDoc, monitorDocClash } from './docs.js';
import {
  discardMarker,
  fieldRuleText,
  fieldsText,
  limitsText,
  monitorFields,
  monitorLimits,
  monitorOps,
  opsText,
  requiredText,
} from './rules.js';
import { layerFor } from './test-monitors.js';

afterEach(closeAll);

/** 临时目录里的一份元文档 */
function docFile(text: string): string {
  const file = join(tempDir(), 'monitor.md');
  writeFileSync(file, text);
  return file;
}

/** 文字里出现的数，每个整个取出来 */
const numbersIn = (text: string) => text.match(/\d+/g) ?? [];

describe('元文档', () => {
  it('仓库里的那份：启动时的检查通过；四个占位由程序填好，每个字段、每个比法、约定的标记都在里面', async () => {
    const doc = createMonitorDoc();
    expect(doc.check()).toBeUndefined();

    const text = await doc.read();
    expect(text).not.toMatch(/\{\{[^{}\n]*\}\}/);
    expect(text).toContain(fieldsText());
    expect(text).toContain(opsText());
    expect(text).toContain(limitsText());
    expect(text).toContain(discardMarker);
    for (const { name } of monitorFields) expect(text).toContain(`- ${name}（`);
    // 规则相同的几种合在一行（「- gt、gte、lt、lte（…）」），每种都在某一行开头的那一串里
    for (const { op } of monitorOps) {
      expect(opsText()).toMatch(new RegExp(`^- ([a-z]+、)*${op}[（、]`, 'm'));
    }
  });

  it('字段表：每个字段一行，「名字（必填与否）：短说明」，有范围的要求的接在短说明后面', () => {
    const lines = fieldsText().split('\n');
    expect(lines).toHaveLength(monitorFields.length);
    monitorFields.forEach((field, index) => {
      expect(lines[index]).toBe(
        `- ${field.name}（${requiredText[field.required]}）：${fieldRuleText(field)}`,
      );
      expect(fieldRuleText(field).startsWith(field.text)).toBe(true);
      if ('range' in field) expect(lines[index]!.endsWith(field.range)).toBe(true);
    });
    // 范围里的数取自上限
    const rangeOf = (name: string) =>
      fieldRuleText(monitorFields.find((field) => field.name === name)!);
    expect(rangeOf('interval_minutes')).toContain(`${monitorLimits.maxIntervalMinutes}`);
    expect(rangeOf('rearm_minutes')).toContain(`${monitorLimits.maxIntervalMinutes}`);
    expect(rangeOf('show')).toContain(`${monitorLimits.maxShow}`);
  });

  it('比较方式：挨着的、规则相同的几种合成一行，比较方式和名称按先后用顿号连起来', () => {
    const lines = opsText()
      .split('\n')
      .map((line) => /^- (.+?)（(.+?)）：(.+)$/.exec(line)!);
    // 每种比较方式恰好出现一次，先后照出处；每行的规则是这一行里每一种的规则
    expect(lines.flatMap((line) => line[1]!.split('、'))).toEqual(monitorOps.map(({ op }) => op));
    expect(lines.flatMap((line) => line[2]!.split('、'))).toEqual(
      monitorOps.map(({ name }) => name),
    );
    for (const line of lines) {
      for (const op of line[1]!.split('、')) {
        expect(monitorOps.find((entry) => entry.op === op)!.rule).toBe(line[3]);
      }
    }
    // 能合的都合了：相邻两行的规则不同；gt、gte、lt、lte 在同一行
    for (let index = 1; index < lines.length; index++) {
      expect(lines[index]![3]).not.toBe(lines[index - 1]![3]);
    }
    expect(lines.some((line) => line[1] === 'gt、gte、lt、lte')).toBe(true);
    expect(numbersIn(opsText())).toContain(`${monitorLimits.maxInValues}`);
  });

  it('上限：数取自 monitorLimits', () => {
    const values = [
      monitorLimits.maxDepth,
      monitorLimits.maxComparisons,
      monitorLimits.maxValueChars,
      monitorLimits.maxPathChars,
      monitorLimits.maxItems,
      monitorLimits.maxShownChars,
      monitorLimits.maxEventItems,
      monitorLimits.maxEventChars,
    ].map(String);
    // 按整个数比（「20」不算在「200」里）；几项的值相同时（两个 200）要出现那么多次
    const numbers = numbersIn(limitsText());
    for (const value of new Set(values)) {
      const wanted = values.filter((other) => other === value).length;
      expect(numbers.filter((number) => number === value).length, value).toBeGreaterThanOrEqual(
        wanted,
      );
    }
  });

  it('每次读都重新读文件；行内的 {{marker}} 可以出现几次，都填成约定的标记', async () => {
    const file = docFile('第一版 {{fields}} {{ops}} {{limits}} {{marker}}');
    const doc = createMonitorDoc({ file });
    expect(await doc.read()).toMatch(/^第一版 /);
    writeFileSync(file, '第二版 {{limits}} {{ops}} {{fields}} 回 {{marker}}；只回 {{marker}}');
    expect(await doc.read()).toBe(
      `第二版 ${limitsText()} ${opsText()} ${fieldsText()} 回 ${discardMarker}；只回 ${discardMarker}`,
    );
  });

  it('启动时的检查：文件读不了、有不认得的占位、缺了占位，都说出来', () => {
    const label = '监听任务的文档（src/server/monitors/docs/monitor.md）';
    expect(createMonitorDoc({ file: join(tempDir(), 'none.md') }).check()).toBe(
      `${label}读不了：ENOENT`,
    );
    expect(
      createMonitorDoc({
        file: docFile('{{fields}} {{ops}} {{limits}} {{marker}} {{ field }}'),
      }).check(),
    ).toBe(`${label}有误：不认得的占位 {{ field }}`);
    expect(createMonitorDoc({ file: docFile('{{ops}}') }).check()).toBe(
      `${label}有误：缺了占位 {{fields}}，缺了占位 {{limits}}，缺了占位 {{marker}}`,
    );
  });

  it('运行中读不了、占位不对：抛服务层的 docs 错误', async () => {
    const file = docFile('{{fields}} {{ops}} {{limits}} {{marker}}');
    const doc = createMonitorDoc({ file });
    writeFileSync(file, '{{fields}} {{ops}} {{marker}}');
    const error = await doc.read().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceError);
    expect(error).toMatchObject({ kind: 'docs', message: '监听任务的文档读取失败' });
  });

  it('有服务叫 monitor 时和元文档重名', () => {
    expect(monitorDocClash([{ name: 'qweather' }])).toBeUndefined();
    expect(monitorDocClash([{ name: 'qweather' }, { name: 'monitor' }])).toBe(
      '服务名 monitor 与监听任务的文档冲突',
    );
  });
});

describe('read_docs 读元文档', () => {
  function readDocs(withMonitorDoc: boolean) {
    const { layer } = layerFor([fakeService()]);
    const monitorDoc = withMonitorDoc
      ? createMonitorDoc({
          file: docFile('监听任务的写法\n{{fields}}\n{{ops}}\n{{limits}}\n只回 {{marker}}'),
        })
      : undefined;
    const tool = createServiceTools(layer, monitorDoc ? { monitorDoc } : {})[0]!;
    const run = (input: Record<string, unknown>) =>
      Promise.resolve(
        tool.execute(tool.input.parse(input), {
          conversation: {},
          replyId: 'r1',
          triggers: [],
          abortSignal: new AbortController().signal,
          logger: silentLogger,
          env: {},
        }),
      ) as Promise<string>;
    return { tool, run };
  }

  it('给了元文档：说明里多一句，doc 写 monitor 时读它（写了 section 也不管），界面摘要是「监听任务的写法」', async () => {
    const { tool, run } = readDocs(true);
    expect(tool.description).toContain(
      'doc 填 monitor（无需填写 section）时读取「监听任务的写法」',
    );
    const expected = `监听任务的写法\n${fieldsText()}\n${opsText()}\n${limitsText()}\n只回 ${discardMarker}`;
    expect(await run({ doc: 'monitor' })).toBe(expected);
    expect(await run({ doc: 'monitor', section: 'search' })).toBe(expected);
    expect(tool.summary!({ input: { doc: 'monitor' } })).toBe('监听任务的写法');
    // 服务的文档照旧
    expect(await run({ doc: 'demo', section: 'search' })).toBe('# demo 的 search 一节\n');
  });

  it('没给元文档：说明照旧，doc 写 monitor 是没有这个服务', async () => {
    const { tool, run } = readDocs(false);
    expect(tool.description).not.toContain('monitor');
    const error = await run({ doc: 'monitor' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolError);
    expect((error as ToolError).message).toBe('服务不存在：monitor（可用的服务：demo）');
  });
});
