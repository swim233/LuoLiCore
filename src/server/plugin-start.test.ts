import { describe, expect, it } from 'vitest';
import { definePlugin, type PluginStart } from '../plugin-api.js';
import { startPlugins } from './plugin-start.js';
import { recordingLogger } from './test-kit.js';

// 插件的启动钩子（ADR-0025）：核心服务启动时调一次，钩子给自己的设置项报状态、要提示的话打到 stderr 与日志；
// 出错、超时、报了不认识的键都不让启动失败

const settings = [
  { name: 'ALPHA_SWITCH', title: '开关', kind: 'switch' as const, default: true },
  { name: 'ALPHA_COUNT', title: '条数', kind: 'int' as const, default: 1, min: 1, max: 9 },
];

function plugin(name: string, start?: PluginStart, own = settings) {
  return definePlugin({
    name,
    settings: own.map((setting) => ({
      ...setting,
      name: setting.name.replace('ALPHA', name.toUpperCase()),
    })),
    ...(start ? { start } : {}),
  });
}

async function run(plugins: ReturnType<typeof plugin>[], timeoutMs?: number) {
  const { logger, entries } = recordingLogger();
  const reports: string[] = [];
  const statuses = await startPlugins({
    plugins,
    logger,
    signal: new AbortController().signal,
    report: (line) => reports.push(line),
    redact: (text) => text.replaceAll('sk-secret-123', '***'),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  return { statuses, reports, entries };
}

describe('startPlugins', () => {
  it('钩子报的状态按设置项名收下；提示打到 stderr、日志记 plugins.notice（带插件名）；钩子拿到的 logger 每行带插件名', async () => {
    const { statuses, reports, entries } = await run([
      plugin('alpha', ({ logger }) => {
        logger.info({ found: true }, 'alpha.checked');
        return {
          statuses: { ALPHA_SWITCH: 'obscura 0.2.8' },
          notices: ['第一句提示', '第二句\n换了行'],
        };
      }),
      plugin('beta'),
    ]);

    expect([...statuses]).toEqual([['ALPHA_SWITCH', 'obscura 0.2.8']]);
    expect(reports).toEqual(['第一句提示', '第二句 换了行']);
    expect(entries.filter((entry) => entry.msg === 'plugins.notice')).toEqual([
      { level: 'info', msg: 'plugins.notice', fields: { plugin: 'alpha', notice: '第一句提示' } },
      {
        level: 'info',
        msg: 'plugins.notice',
        fields: { plugin: 'alpha', notice: '第二句 换了行' },
      },
    ]);
    expect(entries.find((entry) => entry.msg === 'alpha.checked')!.fields).toEqual({
      found: true,
      plugin: 'alpha',
    });
  });

  it('状态压成一行、最多 100 个字符；不是本插件设置项的键、不是字符串和空的值丢掉，记 plugins.status_dropped', async () => {
    const { statuses, entries } = await run([
      plugin('alpha', () => ({
        statuses: {
          ALPHA_SWITCH: ` 第一行\n第二行${'字'.repeat(200)} `,
          ALPHA_COUNT: '   ',
          BETA_SWITCH: '别人的',
          UNKNOWN: '不认识',
        },
      })),
      plugin('beta', () => ({ statuses: { BETA_SWITCH: 42 as unknown as string } })),
    ]);

    const text = statuses.get('ALPHA_SWITCH')!;
    expect([...text]).toHaveLength(100);
    expect(text.startsWith('第一行 第二行字')).toBe(true);
    expect([...statuses.keys()]).toEqual(['ALPHA_SWITCH']);
    expect(
      entries
        .filter((entry) => entry.msg === 'plugins.status_dropped')
        .map((entry) => entry.fields),
    ).toEqual([
      { plugin: 'alpha', setting: 'ALPHA_COUNT' },
      { plugin: 'alpha', setting: 'BETA_SWITCH' },
      { plugin: 'alpha', setting: 'UNKNOWN' },
      { plugin: 'beta', setting: 'BETA_SWITCH' },
    ]);
  });

  it('钩子抛错：这个插件没有状态，stderr 与日志各一行（只有错误的说明，抹掉秘密），别的插件照常', async () => {
    const { statuses, reports, entries } = await run([
      plugin('alpha', () => {
        throw new Error('读不到 sk-secret-123\n第二行');
      }),
      plugin('beta', async () => ({ statuses: { BETA_SWITCH: '可用' } })),
    ]);

    expect([...statuses]).toEqual([['BETA_SWITCH', '可用']]);
    expect(reports).toEqual(['插件 alpha 的启动检查出错，已跳过：读不到 *** 第二行']);
    expect(entries.filter((entry) => entry.msg === 'plugins.start_failed')).toEqual([
      {
        level: 'warn',
        msg: 'plugins.start_failed',
        fields: { plugin: 'alpha', error: '读不到 *** 第二行' },
      },
    ]);
  });

  it('钩子超时：不再等它，中止信号触发，这个插件没有状态；stderr 与日志各一行', async () => {
    let aborted = false;
    const { statuses, reports, entries } = await run(
      [
        plugin(
          'alpha',
          ({ signal }) =>
            new Promise((resolve) => {
              signal.addEventListener('abort', () => {
                aborted = true;
                // 中止以后才报的状态不算
                resolve({ statuses: { ALPHA_SWITCH: '晚了' } });
              });
            }),
        ),
        plugin('beta', () => ({ statuses: { BETA_SWITCH: '可用' } })),
      ],
      50,
    );

    expect(aborted).toBe(true);
    expect([...statuses]).toEqual([['BETA_SWITCH', '可用']]);
    expect(reports).toEqual(['插件 alpha 的启动检查超时（0.05 秒），已跳过']);
    expect(entries.find((entry) => entry.msg === 'plugins.start_failed')!.fields).toEqual({
      plugin: 'alpha',
      timedOut: true,
    });
  });

  it('核心服务退出时钩子的中止信号触发', async () => {
    const stopping = new AbortController();
    let seen: AbortSignal | undefined;
    await startPlugins({
      plugins: [
        plugin('alpha', ({ signal }) => {
          seen = signal;
        }),
      ],
      logger: recordingLogger().logger,
      signal: stopping.signal,
      report: () => {},
    });
    expect(seen!.aborted).toBe(false);
    stopping.abort();
    expect(seen!.aborted).toBe(true);
  });

  it('没有钩子、钩子什么都不返回：没有状态，什么都不打', async () => {
    const { statuses, reports, entries } = await run([plugin('alpha', () => {}), plugin('beta')]);
    expect(statuses.size).toBe(0);
    expect(reports).toEqual([]);
    expect(entries).toEqual([]);
  });
});
