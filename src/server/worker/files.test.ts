import { existsSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isStoredToolContent } from '../../core/index.js';
import { ok, router, serve } from '../../net/test-server.js';
import { downloadReasons } from '../send-files/download.js';
import { png, samples } from '../send-files/test-files.js';
import type { SentFile, SentFilesUi } from '../send-files/ui.js';
import { fakeClock, gate, testStorage, waitUntil } from '../test-kit.js';
import { saveTextNote } from './texts.js';
import {
  call,
  cleanUp,
  dispatch,
  namesOf,
  onCleanup,
  outputsOf,
  plain,
  refsIn,
  refused,
  say,
  scripted,
  setup,
  type CallOptions,
  type Step,
} from './test-workers.js';
import { createRunWorkerTool, deliverText } from './tool.js';
import { openWorkersDb } from './workers-db.js';

// 文件交接：worker 存、结论后面列出来、她凭编号发，经真的服务装配。下载、类型、上限的规矩见 send-files/ 的测试，存取和清理见
// saved-files.test.ts，在 Telegram 里发见 telegram.test.ts

afterEach(cleanUp);

const cat = png(10, 10, 31);
const pdf = samples['application/pdf'];
/** 当外网的本地服务 */
const site = async () =>
  (
    await serve(
      router({
        '/cat.png': ok(Buffer.from(cat), { 'content-type': 'image/png' }),
        '/b.pdf': ok(Buffer.from(pdf), { 'content-type': 'application/pdf' }),
        '/page': ok('<!doctype html><title>猫</title>', { 'content-type': 'text/html' }),
      }),
    )
  ).origin;

const saveText = (...files: Array<[filename: string, content: string]>) =>
  call(['save_text_file', { files: files.map(([filename, content]) => ({ filename, content })) }]);
const saveUrls = (...urls: string[]) => call(['save_file', { urls }]);
const send = (urls: string[]) => call(['send_file', { urls }]);
/** 发 worker 存的全部文件（编号从请求里读） */
const sendSaved = (options: CallOptions) => send(refsIn(options));

/** 请求里最近一批工具的结果或报错 */
const lastOutputs = (options: CallOptions | undefined): string[] => {
  const last = options?.prompt.at(-1);
  if (last?.role !== 'tool') throw new Error('请求的最后一条不是工具的结果');
  return last.content.flatMap((part) =>
    part.type === 'tool-result' && 'value' in part.output ? [String(part.output.value)] : [],
  );
};
/** 编号换成 # 加序号，照出现的先后 */
const numbered = (text: unknown) => {
  const seen: string[] = [];
  return String(text).replace(/#[0-9a-f]{6}/g, (ref) => {
    if (!seen.includes(ref)) seen.push(ref);
    return `#${seen.indexOf(ref) + 1}`;
  });
};
/** 发送工具的结果：文字和给界面的 */
const sentOf = (output: unknown) => {
  if (!isStoredToolContent(output)) throw new Error(`不是发送的结果：${String(output)}`);
  const [text] = output.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []));
  return { text: text!, ui: output.ui as SentFilesUi };
};

/** 面板取到的发出去的文件 */
const contentOf = async (
  service: Awaited<ReturnType<typeof setup>>['service'],
  file: SentFile | undefined,
) => (await service.request(`/api/files/${file!.file!.slice('luoli-file:'.length)}`)).text();

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-worker-files-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('worker 存文件', () => {
  it('网上的和自己写的：结果每行带编号，没存成的写原因；结论后面照存的先后列出来', async () => {
    const origin = await site();
    const model = scripted({
      main: [dispatch({ instructions: '找猫' })],
      workers: {
        找猫: [
          saveUrls(`${origin}/cat.png`, `${origin}/page`, `${origin}/b.pdf`, `${origin}/none`),
          saveText(['比较.md', '甲比乙好'], ['数据.csv', 'a,b']),
          say('找到了'),
        ],
      },
    });
    const { round, requests } = await setup({ model });
    const [output] = outputsOf(await round());

    const { workers } = requests();
    expect(lastOutputs(workers[1]).map(numbered)).toEqual([
      [
        '已保存 2 个文件，2 个未保存。',
        '已保存：',
        '1. #1 图片 cat.png（PNG，10×10，30 B）',
        '2. #2 文档 b.pdf（PDF，14 B）',
        '未保存：',
        `1. ${origin}/page：${downloadReasons.webpage}`,
        `2. ${origin}/none：下载失败（HTTP 404）`,
      ].join('\n'),
    ]);
    expect(lastOutputs(workers[2]).map(numbered)).toEqual([
      '已保存 2 个文件：\n1. #1 比较.md（Markdown，12 B）\n2. #2 数据.csv（CSV，3 B）',
    ]);
    expect(numbered(output).split('\n').slice(1)).toEqual([
      '找到了',
      '',
      '已保存的文件，可用 send_file 发送：',
      '- #1：图片 cat.png（PNG，10×10，30 B）',
      '- #2：文档 b.pdf（PDF，14 B）',
      '- #3：比较.md（Markdown，12 B）',
      '- #4：数据.csv（CSV，3 B）',
    ]);
  });

  it('一个都没存成、文件写不进去、文本文件有误：报错，worker 接着做；结论后面什么都不列', async () => {
    const origin = await site();
    const model = scripted({
      main: [dispatch({ instructions: '找猫' })],
      workers: {
        找猫: [
          saveUrls(`${origin}/cat.png`, `${origin}/none`),
          saveText(['比较.md', '甲']),
          saveText(['比较', '甲']),
          say('没存成'),
        ],
      },
    });
    const { round, requests, store } = await setup({ model, workerFilesDir: '/dev/null/files' });
    const [output] = outputsOf(await round());

    const { workers } = requests();
    expect(workers.slice(1).flatMap(lastOutputs)).toEqual([
      `未保存任何文件：\n1. ${origin}/cat.png：保存失败\n2. ${origin}/none：下载失败（HTTP 404）`,
      '未保存任何文件：\n1. 比较.md：保存失败',
      expect.stringContaining('扩展名'),
    ]);
    expect(String(output).split('\n').slice(1)).toEqual(['没存成']);
    expect((await store.calls()).find(({ purpose }) => purpose === 'worker')).toMatchObject({
      outcome: 'completed',
    });
  });

  it.each<[string, Partial<Parameters<typeof setup>[0]>, string[]]>([
    ['两个发送工具都有', {}, ['save_file', 'save_text_file']],
    ['没有发送文本文件的', { env: { LUOLI_TOOL_SEND_TEXT_FILE: 'off' } }, ['save_file']],
    ['回复前的钩子去掉了发送文本文件的', { removeTools: ['send_text_file'] }, ['save_file']],
    ['没有发送文件的', { env: { LUOLI_TOOL_SEND_FILE: 'off' } }, []],
    ['回复前的钩子去掉了发送文件的', { removeTools: ['send_file'] }, []],
    ['会话的平台发不了文件', { platform: 'cli' }, []],
  ])('照她这一次发不发得了给：%s', async (_name, options, expected) => {
    const model = scripted({ main: [dispatch({ instructions: '查甲' })] });
    const s = await setup({ model, ...options });
    await s.round();

    const { main, workers } = s.requests();
    expect(namesOf(workers[0]).filter((name) => name.startsWith('save_'))).toEqual(expected);
    expect(namesOf(main[0]).filter((name) => name.startsWith('save_'))).toEqual([]);
    const system = String(workers[0]!.prompt[0]!.content);
    expect(system.endsWith(`\n${saveTextNote}`)).toBe(expected.includes('save_text_file'));
    expect(system.includes('save_text_file')).toBe(expected.includes('save_text_file'));
    // 她的分派工具：能存文本文件时在讲同时分派的那一行后面多一行，别的时候一字不差
    const run = main[0]!.tools!.find(({ name }) => name === 'run_worker')!;
    const lines = (run as { description: string }).description.split('\n');
    const at = lines.indexOf(deliverText);
    expect(at > 0).toBe(expected.includes('save_text_file'));
    if (at > 0) expect(lines.splice(at, 1) && lines[at - 1]).toMatch(/^worker 看不到此会话/);
    expect(lines.join('\n')).toBe(createRunWorkerTool(() => s.service.workers!, []).description);
  });
});

it('发不发得了每次回复时再问：投递方后来才登记的（Telegram 前端起来以前打开过会话），下一次就有', async () => {
  const model = scripted({
    main: [dispatch({ instructions: '查甲' }), say('好'), dispatch({ instructions: '查甲' })],
  });
  const { round, requests, service } = await setup({ model, platform: 'telegram' });
  await round();
  service.deliveries.register('telegram', async () => []);
  await round();

  const { main, workers } = requests();
  const told = [main[0], main[2]].map((options) => JSON.stringify(options!.tools));
  expect(told.map((tools) => tools.includes(deliverText))).toEqual([false, true]);
  expect(workers.map((options) => namesOf(options).includes('save_text_file'))).toEqual([
    false,
    true,
  ]);
});

describe('转到后台的', () => {
  it('各自的文件列在各自的结论后面；失败的存过也不列', async () => {
    const clock = fakeClock('2026-12-22T08:40:00.000Z');
    const { promise, open } = gate();
    const saveThen = (name: string, step: Step) => [
      saveText([name, '内容']),
      async () => (await promise, step),
    ];
    const model = scripted({
      main: [
        dispatch({ instructions: '查甲' }, { instructions: '查乙' }, { instructions: '查丙' }),
      ],
      workers: {
        查甲: saveThen('甲.md', say('甲的结论')),
        查乙: saveThen('乙.md', refused(403)),
        查丙: saveThen('丙.md', say('丙的结论')),
      },
    });
    const s = await setup({ model, clock });
    const replying = s.round();
    await waitUntil(() => s.requests().workers.length === 6);
    clock.advance(60_000);
    await replying;
    open();
    const events = async () =>
      (await s.store.list()).filter(({ metadata }) => metadata?.event?.type === 'worker');
    await waitUntil(async () => (await events()).length === 1);

    const [part] = (await events())[0]!.parts;
    const paragraphs = numbered(part?.type === 'text' && part.text).split('\n\nworker #');
    expect(paragraphs.slice(1).map((text) => text.split('\n').slice(2).join('\n'))).toEqual([
      '结论：\n甲的结论\n\n已保存的文件，可用 send_file 发送：\n- #2：甲.md（Markdown，6 B）',
      '',
      '结论：\n丙的结论\n\n已保存的文件，可用 send_file 发送：\n- #5：丙.md（Markdown，6 B）',
    ]);
    await waitUntil(() => !s.service.chats!.busy(s.id));
  });
});

describe('她凭编号发', () => {
  it('和网址混着填，照填的先后；重复的只发一次，没有的写明；发出去的和存的一样', async () => {
    const origin = await site();
    const model = scripted({
      main: [
        dispatch({ instructions: '整理' }),
        (options) => {
          const [ref] = refsIn(options);
          return send([`${origin}/b.pdf`, ref!, '#ffffff', ref!.slice(1).toUpperCase()]);
        },
      ],
      workers: { 整理: [saveText(['比较.md', '甲比乙好']), say('整理好了')] },
    });
    const { round, service } = await setup({ model });
    const [, output] = outputsOf(await round());

    const { text, ui } = sentOf(output);
    expect(text.split('\n')).toEqual([
      '已发送 2 个文件，1 个未发送。',
      '已发送：',
      '1. 文档 b.pdf（PDF，14 B）',
      expect.stringMatching(/^2\. .*比较\.md（.*12 B）$/),
      '未发送：',
      '1. 文件 #ffffff 不存在或已过期',
    ]);
    const files = ui.groups.flatMap((group) => group.files);
    expect(files.map(({ name }) => name)).toEqual(['b.pdf', '比较.md']);
    expect(await contentOf(service, files[1])).toBe('甲比乙好');
  });

  it('只认这个会话的；重启以后、关掉了分派的开关也还能发；文件没了就发不了', async () => {
    const root = tempDir();
    const storage = testStorage();
    const path = join(root, 'workers.db');
    const workerFilesDir = join(root, 'worker-files');
    const start = async (main: Parameters<typeof scripted>[0]['main'], more = {}) => {
      const workersDb = openWorkersDb(path);
      onCleanup(() => workersDb.close());
      return setup({
        model: scripted({ main, workers: { 整理: [saveText(['比较.md', '甲']), say('好了')] } }),
        storage,
        workersDb,
        workerFilesDir,
        ...more,
      });
    };
    let ref = '';
    const first = await start([
      dispatch({ instructions: '整理' }),
      (options) => ((ref = refsIn(options)[0]!), say('好了')),
    ]);
    await first.round();

    const other = await start([() => send([ref])]);
    expect(outputsOf(await other.round())).toEqual([
      `未发送任何文件：\n1. 文件 ${ref} 不存在或已过期`,
    ]);

    const again = await start([() => send([ref]), say('发了'), () => send([ref])], {
      conversationId: first.id,
      env: { LUOLI_WORKER: 'off' },
    });
    expect(sentOf(outputsOf(await again.round())[0]).text).toContain('比较.md');
    rmSync(join(workerFilesDir, ref.slice(1)));
    expect(outputsOf(await again.round())).toEqual([
      `未发送任何文件：\n1. 文件 ${ref} 不存在或已过期`,
    ]);
  });
});

describe('改短以后仍超长', () => {
  const long = (word: string) => word.repeat(2001);

  it('完整的那份存成文件，结论里写明编号，她能发出来', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '写长' }), sendSaved],
      workers: { 写长: [say(long('一')), say(long('二')), say(long('三'))] },
    });
    const { round, requests, service } = await setup({ model });
    const [output, sent] = outputsOf(await round());

    expect(numbered(output).split('\n').slice(1)).toEqual([
      '三'.repeat(2000),
      '（结论过长，后文已省略，全文见文件 #1）',
      '',
      '已保存的文件，可用 send_file 发送：',
      '- #1：完整结论.md（Markdown，5.9 KB）',
    ]);
    const [file] = sentOf(sent).ui.groups.flatMap((group) => group.files);
    expect(await contentOf(service, file)).toBe(long('三'));
    expect(requests().workers).toHaveLength(3);
  });

  it('不能存文本文件、文件写不进去：和以前一样只截断，仍算完成', async () => {
    for (const options of [
      { env: { LUOLI_TOOL_SEND_TEXT_FILE: 'off' } },
      { workerFilesDir: '/dev/null/files' },
    ]) {
      const model = scripted({
        main: [dispatch({ instructions: '写长' })],
        workers: { 写长: [say(long('一')), say(long('二')), say(long('三'))] },
      });
      const { round } = await setup({ model, ...options });
      expect(
        String(outputsOf(await round())[0])
          .split('\n')
          .slice(1),
      ).toEqual(['三'.repeat(2000), '（结论过长，后文已省略）']);
    }
  });
});

it('满 30 天的 worker 存的文件，前端都起来以后才连同记录清掉；没启动成就退出的不动', async () => {
  const root = tempDir();
  const workersDb = openWorkersDb(join(root, 'workers.db'));
  const workerFilesDir = join(root, 'worker-files');
  const clock = fakeClock(new Date().toISOString());
  let ref = '';
  const s = await setup({
    model: scripted({
      main: [
        dispatch({ instructions: '整理' }),
        (options) => ((ref = refsIn(options)[0]!), say('好了')),
        () => send([ref]),
      ],
      workers: { 整理: [saveText(['比较.md', '甲']), say('好了')] },
    }),
    tools: [plain('alpha')],
    clock,
    workersDb,
    workerFilesDir,
  });
  await s.round();
  const path = join(workerFilesDir, ref.slice(1));
  const written = new Date(Date.now() - 1000);
  utimesSync(path, written, written);
  clock.advance(31 * 24 * 3_600_000);
  expect(existsSync(path)).toBe(true);

  await s.service.workers!.start();
  await s.service.workers!.settled();
  expect(existsSync(path)).toBe(false);
  expect(outputsOf(await s.round())).toEqual([`未发送任何文件：\n1. 文件 ${ref} 不存在或已过期`]);
  s.service.workers!.close();
});
