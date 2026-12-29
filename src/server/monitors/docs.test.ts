import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import { fakeService, tempDir } from '../services/test-services.js';
import { createServiceTools } from '../services/tools.js';
import { createMonitorDoc } from './docs.js';
import {
  discardMarker,
  fieldsText,
  limitsText,
  monitorFields,
  monitorOps,
  opsText,
} from './rules.js';
import { layerFor } from './test-monitors.js';

afterEach(closeAll);

/** 临时目录里的一份元文档 */
function docFile(text: string): string {
  const file = join(tempDir(), 'monitor.md');
  writeFileSync(file, text);
  return file;
}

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
});
