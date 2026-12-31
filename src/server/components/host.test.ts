import type { Context } from 'cordis';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginHost } from '../plugin-host/host.js';
import { gate, recordingLogger, sleep, waitUntil } from '../test-kit.js';
import type {
  Component,
  ComponentTools,
  Foundation,
  Offers,
  PendingComponent,
} from './component.js';
import { createComponentHost } from './host.js';

// 组件的宿主和总线（ADR-0049）：什么时候启动、谁没启动为什么、启动到一半失败时收干净、分三段停、事件怎么送。用真的
// cordis；组件是测试里现写的，名字、底座的东西也是随便挑的

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Parts = Record<string, unknown>;

/** 一个组件：叫「某某」，没启动时「没有某某」；start 不写时什么都不做 */
function component(
  name: string,
  {
    needs = [],
    optional = [],
    start = () => {},
  }: {
    needs?: readonly string[];
    optional?: readonly string[];
    start?: (parts: Parts, tools: ComponentTools) => unknown;
  } = {},
): Component {
  return { name, title: name.toUpperCase(), affects: `没有 ${name}`, needs, optional, start };
}

function setup(
  components: ReadonlyArray<Component | PendingComponent>,
  timing: Parameters<typeof createComponentHost>[0]['timing'] = {},
) {
  const { logger, entries } = recordingLogger();
  const lines: string[] = [];
  const host = createComponentHost({
    components,
    logger,
    report: (line) => lines.push(line),
    timing,
  });
  cleanups.push(() => host.stop());
  return {
    ...host,
    lines,
    entries,
    /** 底座交出一样东西 */
    provide: (name: string, value: unknown = name) =>
      host.provide(name as keyof Foundation, value as never),
    without: (name: string) => host.without(name as keyof Foundation),
    get: (name: string) => host.get(name as keyof Offers) as unknown,
    /** 这种日志各行的字段，照先后 */
    logged: (msg: string) =>
      entries.filter((entry) => entry.msg === msg).map(({ fields }) => fields),
  };
}

/** 汇总里没启动的一个 */
const missing = (name: string, reason: string) => [
  `  [模块：${name.toUpperCase()}]`,
  `    原因：${reason}`,
  `    影响：没有 ${name}`,
];

const boom = (message: string) => () => {
  throw new Error(message);
};

describe('启动', () => {
  it('要的都到齐了才启动，不看清单和交出的先后；start 里只有写了的那几样；给出的东西别的组件拿得到', async () => {
    const seen: Array<[string, Parts]> = [];
    const record = (name: string, given?: unknown) => (parts: Parts) => {
      seen.push([name, parts]);
      return given;
    };
    const s = setup([
      component('names', { needs: ['faces', 'clock'], start: record('names') }),
      component('faces', {
        needs: ['webState'],
        start: async (parts) => record('faces', '脸')(parts),
      }),
    ]);
    s.provide('storage');
    s.provide('clock');
    await s.settled();
    expect(seen).toEqual([]);
    expect(s.get('faces')).toBeUndefined();

    s.provide('webState');
    await s.settled();
    expect(seen).toEqual([
      ['faces', { webState: 'webState' }],
      ['names', { faces: '脸', clock: 'clock' }],
    ]);
    expect(s.get('faces')).toBe('脸');
    expect(await s.started()).toEqual([]);
    expect(s.logged('components.ready')).toEqual([{ started: 2, notStarted: [], off: [] }]);
  });

  it('启动失败：当场告警，原因有好几行时对齐；靠它的都不启动，别的照常；最后一次列全谁、为什么、影响什么', async () => {
    const started: string[] = [];
    const s = setup([
      component('names', { needs: ['faces'], start: () => started.push('names') }),
      component('faces', {
        needs: ['clock'],
        start: boom('无法打开数据库\r\nfaces.db\n\n  第 3 页\n'),
      }),
      component('list', { needs: ['names'], start: () => started.push('list') }),
      component('late', { start: async () => Promise.reject(new Error('异步启动失败')) }),
      component('titles', { needs: ['clock'], start: () => void started.push('titles') }),
    ]);
    s.provide('clock');
    await s.settled();
    expect(started).toEqual(['titles']);
    expect(s.lines.toSorted()).toEqual([
      [
        '[模块：FACES] 启动失败：无法打开数据库',
        '                        faces.db',
        '                          第 3 页',
      ].join('\n'),
      '[模块：LATE] 启动失败：异步启动失败',
    ]);
    expect(s.logged('components.failed')).toContainEqual({
      component: 'faces',
      error: '无法打开数据库 faces.db 第 3 页',
    });

    expect(await s.started()).toEqual([
      '启动完成，4 个模块未启动：',
      ...missing('names', '依赖的模块「FACES」未启动'),
      ...missing(
        'faces',
        ['无法打开数据库', '          faces.db', '            第 3 页'].join('\n'),
      ),
      ...missing('list', '依赖的模块「NAMES」未启动'),
      ...missing('late', '异步启动失败'),
    ]);
    expect(s.logged('components.ready')).toEqual([
      { started: 1, notStarted: ['names', 'faces', 'list', 'late'], off: [] },
    ]);
  });

  it('互相依赖（可有可无的也算）：这一圈都不启动，说清是哪一圈；圈外靠它们的也不启动', async () => {
    const started: string[] = [];
    const start = () => void started.push('启动了');
    const s = setup([
      component('a', { needs: ['b'], start }),
      component('b', { optional: ['c'], start }),
      component('c', { needs: ['a'], start }),
      component('outside', { needs: ['a'], start }),
      component('d', { needs: ['e'], start }),
      component('e', { needs: ['d'], start }),
    ]);
    expect(await s.started()).toEqual([
      '启动完成，6 个模块未启动：',
      ...missing('a', '模块循环依赖（A → B → C → A）'),
      ...missing('b', '模块循环依赖（B → C → A → B）'),
      ...missing('c', '模块循环依赖（C → A → B → C）'),
      ...missing('outside', '依赖的模块「A」未启动'),
      ...missing('d', '模块循环依赖（D → E → D）'),
      ...missing('e', '模块循环依赖（E → D → E）'),
    ]);
    expect(started).toEqual([]);
    // 日志里不叫模块
    expect(s.logged('components.failed')[0]).toEqual({
      component: 'a',
      error: '循环依赖（A → B → C → A）',
    });
  });

  it('底座说这次没有的：少不了它的不启用，不告警，靠它们的也是；同时还缺别的也算不启用', async () => {
    const s = setup([
      component('faces', { needs: ['webState'] }),
      component('names', { needs: ['broken', 'faces'] }),
      component('broken', { start: boom('数据库已损坏') }),
    ]);
    s.without('webState');
    expect(await s.started()).toEqual([
      '启动完成，1 个模块未启动：',
      ...missing('broken', '数据库已损坏'),
    ]);
    expect(s.logged('components.ready')).toEqual([
      { started: 0, notStarted: ['broken'], off: ['faces', 'names'] },
    ]);
  });

  it('还没迁的（只有声明）：由底座交出，组件照常依赖它；说了没有的靠它的不启用；遗漏的列进汇总，靠它的也列', async () => {
    const seen: Parts[] = [];
    const s = setup([
      { name: 'tasks' },
      { name: 'location' },
      { name: 'memories' },
      component('workers', { needs: ['tasks'], start: (parts) => void seen.push(parts) }),
      component('places', { needs: ['location'] }),
      component('digest', { needs: ['memories'] }),
    ]);
    expect(s.get('tasks')).toBeUndefined();
    s.provide('tasks', '任务');
    s.without('location');
    await s.settled();
    expect(s.get('tasks')).toBe('任务');
    expect(seen).toEqual([{ tasks: '任务' }]);
    expect(await s.started()).toEqual([
      '启动完成，2 个模块未启动：',
      '  [模块：memories]',
      '    原因：装配时遗漏此模块，属于代码错误',
      '    影响：此模块的功能在本次运行中均不可用',
      ...missing('digest', '缺少依赖项 memories'),
    ]);
    expect(s.logged('components.ready')).toEqual([
      { started: 1, notStarted: ['digest'], off: ['places'] },
    ]);
    expect(s.logged('components.part_missing')).toEqual([{ part: 'memories' }]);
  });

  it('底座该交的没有交：最后核对时算缺少，不一直等', async () => {
    const seen: Parts[] = [];
    const s = setup([
      component('faces', { needs: ['webState'] }),
      component('names', { optional: ['views'], start: (parts) => void seen.push(parts) }),
    ]);
    expect(await s.started()).toEqual([
      '启动完成，1 个模块未启动：',
      ...missing('faces', '缺少依赖项 webState'),
    ]);
    expect(seen).toEqual([{ views: undefined }]);
    expect(s.logged('components.part_missing')).toEqual([{ part: 'webState' }, { part: 'views' }]);
  });

  it.each<[string, Component[], unknown]>([
    [
      '启动好了：拿到它给出的',
      [component('faces', { start: async () => sleep(5).then(() => '脸') })],
      '脸',
    ],
    ['启动失败：拿到 undefined', [component('faces', { start: boom('数据库已损坏') })], undefined],
    [
      '它靠的没启动',
      [component('faces', { needs: ['db'] }), component('db', { start: boom('数据库已损坏') })],
      undefined,
    ],
    ['底座这次没有它要的', [component('faces', { needs: ['webState'] })], undefined],
  ])('可有可无的：等它有了结果才启动。%s', async (_, others, expected) => {
    const seen: Parts[] = [];
    const s = setup([
      component('names', { optional: ['faces'], start: (parts) => void seen.push(parts) }),
      ...others,
    ]);
    s.without('webState');
    await s.settled();
    expect(seen).toEqual([{ faces: expected }]);
  });

  it('启动慢的：只等到时限，说一声是哪几个就往下走；启动好以后照常接上，不再说', async () => {
    const slow = gate();
    const s = setup(
      [
        component('faces', { start: async () => slow.promise.then(() => '脸') }),
        component('names', { start: async () => slow.promise }),
        // 等着别的、已经启动好的都不算
        component('list', { needs: ['faces'] }),
        component('titles'),
      ],
      { settleMs: 10 },
    );
    await s.settled();
    expect(s.get('faces')).toBeUndefined();
    const lines = [
      '[模块：FACES] 尚未启动完成，转为后台继续启动',
      '[模块：NAMES] 尚未启动完成，转为后台继续启动',
    ];
    expect(s.lines).toEqual(lines);
    expect(s.logged('components.still_starting')).toEqual([{ components: ['faces', 'names'] }]);

    slow.open();
    expect(await s.started()).toEqual([]);
    expect(s.get('faces')).toBe('脸');
    await s.settled();
    expect(s.lines).toEqual(lines);
  });

  it('等一个组件的结果：启动好以后给出它的东西，启动失败、说了没有的是 undefined；开始退出以后不再等，那时才问的也不等', async () => {
    const slow = gate();
    const s = setup([
      component('faces', { start: async () => slow.promise.then(() => '脸') }),
      component('names', { start: boom('无法打开数据库') }),
      { name: 'tasks' } as PendingComponent,
      component('titles', { needs: ['clock'] }),
      component('avatars', { needs: ['clock'] }),
    ]);
    const outcome = (name: string) => s.outcome(name as keyof Offers) as Promise<unknown>;
    let given: unknown = '尚无结果';
    const waiting = outcome('faces').then((value) => (given = value));
    expect(await outcome('names')).toBeUndefined();
    s.without('tasks');
    expect(await outcome('tasks')).toBeUndefined();
    expect(given).toBe('尚无结果');
    slow.open();
    await waiting;
    expect(given).toBe('脸');
    expect(await outcome('faces')).toBe('脸');

    const never = outcome('titles');
    await s.quiesce();
    expect(await never).toBeUndefined();
    expect(await outcome('avatars')).toBeUndefined();
    expect(await outcome('faces')).toBe('脸');
  });

  it('占住端口以后才做的事：开工以后才做，之后才启动好的启动好就做；抛错只告警，组件照常', async () => {
    const seen: string[] = [];
    const slow = gate();
    const s = setup([
      component('a', {
        start: (_, { run }) => {
          run(() => seen.push('a'));
          return 'a 的';
        },
      }),
      component('b', {
        start: async (_, { run }) => {
          run(() => seen.push('b'));
          await slow.promise;
        },
      }),
      component('c', {
        start: (_, { run }) => {
          run(async () => Promise.reject(new Error('无法连接')));
          return 'c 的';
        },
      }),
    ]);
    await sleep(5);
    expect(seen).toEqual([]);
    s.run();
    await sleep(5);
    expect(seen).toEqual(['a']);
    slow.open();
    await waitUntil(() => seen.length === 2);

    expect(s.lines).toEqual(['[模块：C] 后续初始化失败：无法连接']);
    expect(s.logged('components.run_failed')).toEqual([
      { component: 'c', error: 'Error: 无法连接' },
    ]);
    expect(s.get('c')).toBe('c 的');
    expect(await s.started()).toEqual([]);
  });
});

describe('启动到一半失败', () => {
  it('抛出来的转不成文字：照样算启动失败、照样收掉，原因写未知错误；清理里抛的也不影响后面的', async () => {
    const seen: string[] = [];
    const throwing = () => {
      throw Object.create(null);
    };
    const s = setup([
      component('faces', {
        start: (_, { defer }) => {
          defer(() => seen.push('关库'));
          defer(throwing);
          throwing();
        },
      }),
    ]);
    expect(await s.started()).toEqual([
      '启动完成，1 个模块未启动：',
      ...missing('faces', '未知错误'),
    ]);
    expect(seen).toEqual(['关库']);
    expect(s.logged('components.stop_failed')).toEqual([
      { component: 'faces', stage: 'defer', error: '未知错误' },
    ]);
  });

  it('登记过的都收掉：订阅先撤，再停手、收尾，清理后登记的先做', async () => {
    const seen: string[] = [];
    const s = setup([
      component('faces', {
        start: async (_, { bus, quiesce, drain, defer }) => {
          defer(() => seen.push('关库'));
          bus.on('conversation:changed', () => seen.push('收到事件'));
          defer(() => {
            s.bus.emit('conversation:changed', { conversationId: 'c1' });
            seen.push('撤登记');
          });
          quiesce(() => seen.push('停手'));
          drain((sessionsClosed) => sessionsClosed.then(() => seen.push('收尾')));
          await sleep(1);
          throw new Error('数据库已损坏');
        },
      }),
    ]);
    expect(await s.started()).toEqual([
      '启动完成，1 个模块未启动：',
      ...missing('faces', '数据库已损坏'),
    ]);
    expect(seen).toEqual(['停手', '收尾', '撤登记', '关库']);
  });

  it('超过时限：算启动失败，登记过的当场收掉；它后来再登记的也当场收掉，不让它往下走', async () => {
    const seen: string[] = [];
    const slow = gate();
    const s = setup(
      [
        component('faces', {
          start: async (_, { bus, defer }) => {
            defer(() => seen.push('关第一个库'));
            await slow.promise;
            bus.on('conversation:changed', () => seen.push('收到事件'));
            seen.push('不该走到');
          },
        }),
        component('names', {
          start: async (_, { defer }) => {
            await slow.promise;
            defer(() => seen.push('关第二个库'));
            seen.push('不该走到');
          },
        }),
      ],
      { startMs: 10 },
    );
    expect(await s.started()).toEqual([
      '启动完成，2 个模块未启动：',
      ...missing('faces', '启动超时（1 分钟）'),
      ...missing('names', '启动超时（1 分钟）'),
    ]);
    expect(seen).toEqual(['关第一个库']);

    slow.open();
    await sleep(5);
    s.bus.emit('conversation:changed', { conversationId: 'c1' });
    expect(seen).toEqual(['关第一个库', '关第二个库']);
  });
});

/** 一次回复结束的事件 */
const ended = { conversationId: 'c1' };

describe('停止', () => {
  it('分三段：全部同时停手；和会话的关闭同时收尾，等得到会话关完；再照依赖倒序，一个停完才停下一个', async () => {
    const seen: string[] = [];
    /** 做这一步要一会儿：开始、做完各记一次；开始时回复正好结束 */
    const slowly = (what: string) => async () => {
      seen.push(`${what} 开始`);
      if (what.endsWith('撤登记')) s.bus.emit('reply:end', ended);
      await sleep(2);
      seen.push(`${what} 完`);
    };
    const watching = (name: string, needs: string[] = []) =>
      component(name, {
        needs,
        start: (_, { bus, quiesce, drain, defer }) => {
          bus.on('reply:end', () => seen.push(`${name} 收到`));
          defer(slowly(`${name} 关库`));
          defer(slowly(`${name} 撤登记`));
          quiesce(slowly(`${name} 停手`));
          drain(async (sessionsClosed) => {
            seen.push(`${name} 收尾`);
            await sessionsClosed;
            seen.push(`${name} 会话关了`);
          });
          return name;
        },
      });
    const s = setup([watching('names', ['faces']), watching('faces')]);
    await s.settled();

    await s.quiesce();
    expect(seen.splice(0)).toEqual([
      'names 停手 开始',
      'faces 停手 开始',
      'names 停手 完',
      'faces 停手 完',
    ]);

    const sessions = gate();
    const drained = s.drain(sessions.promise);
    await sleep(2);
    // 会话还没关完：回复这时结束，事件照样收得到
    s.bus.emit('reply:end', ended);
    expect(seen.splice(0)).toEqual(['names 收尾', 'faces 收尾', 'faces 收到', 'names 收到']);
    sessions.open();
    await drained;
    expect(seen.splice(0)).toEqual(['names 会话关了', 'faces 会话关了']);
    expect(s.get('faces')).toBe('faces');

    await s.stop();
    expect(seen).toEqual([
      'names 撤登记 开始',
      // 自己的订阅先撤了，它用着的那个还没开始停
      'faces 收到',
      'names 撤登记 完',
      'names 关库 开始',
      'names 关库 完',
      'faces 撤登记 开始',
      'faces 撤登记 完',
      'faces 关库 开始',
      'faces 关库 完',
    ]);
    expect(s.get('faces')).toBeUndefined();
  });

  it('第二段的上限从会话关完以后才算：会话关得慢时，等着它的照样等得到', async () => {
    const seen: string[] = [];
    const sessions = gate();
    const s = setup(
      [
        component('faces', {
          start: (_, { drain }) =>
            drain((sessionsClosed) => sessionsClosed.then(() => seen.push('收尾'))),
        }),
      ],
      { drainMs: 10 },
    );
    await s.settled();
    const drained = s.drain(sessions.promise);
    await sleep(30);
    sessions.open();
    await drained;
    expect(seen).toEqual(['收尾']);
    expect(s.logged('components.stop_timeout')).toEqual([]);
  });

  it('开始退出以后，占住端口以后才做的事不再做', async () => {
    const seen: string[] = [];
    let later!: ComponentTools['run'];
    const s = setup([
      component('faces', {
        start: (_, { run, quiesce }) => {
          later = run;
          run(() => seen.push('开工以前登记的'));
          quiesce(() => run(() => seen.push('停手时登记的')));
        },
      }),
    ]);
    await s.settled();
    const quiesced = s.quiesce();
    s.run();
    later(() => seen.push('退出以后登记的'));
    await quiesced;
    await s.stop();
    expect(seen).toEqual([]);
  });

  it('还没迁成组件的（toolsFor）：和组件一样分段停、占住端口以后才做 run 登记的事；照接入和启动的先后倒着停', async () => {
    const seen: string[] = [];
    const parts = ({ bus, run, quiesce, drain, defer }: ComponentTools, name: string) => {
      bus.on('reply:end', () => seen.push(`${name} 收到`));
      run(() => seen.push(`${name} 开工`));
      quiesce(() => seen.push(`${name} 停手`));
      drain((sessionsClosed) => sessionsClosed.then(() => seen.push(`${name} 收尾`)));
      defer(() => seen.push(`${name} 关库`));
    };
    const s = setup([
      { name: 'tasks' } as PendingComponent,
      { name: 'workers' } as PendingComponent,
      component('names', { needs: ['tasks'], start: (_, tools) => parts(tools, 'names') }),
    ]);
    const toolsFor = (name: string) => s.toolsFor(name as keyof Offers);
    parts(toolsFor('tasks'), 'tasks');
    s.provide('tasks');
    await s.settled();
    parts(toolsFor('workers'), 'workers');
    s.provide('workers');
    // 接过一次的、已经迁好的都不行
    expect(() => toolsFor('tasks')).toThrow('组件 tasks 重复接入');
    expect(() => toolsFor('names')).toThrow('names 不是未迁移的组件');
    expect(seen).toEqual([]);

    s.run();
    expect(seen.splice(0)).toEqual(['tasks 开工', 'names 开工', 'workers 开工']);
    s.bus.emit('reply:end', ended);
    expect(seen.splice(0)).toEqual(['tasks 收到', 'names 收到', 'workers 收到']);

    await s.quiesce();
    expect(seen.splice(0)).toEqual(['workers 停手', 'names 停手', 'tasks 停手']);
    await s.drain(Promise.resolve());
    expect(seen.splice(0)).toEqual(['workers 收尾', 'names 收尾', 'tasks 收尾']);
    await s.stop();
    expect(seen.splice(0)).toEqual(['workers 关库', 'names 关库', 'tasks 关库']);
    s.bus.emit('reply:end', ended);
    expect(seen).toEqual([]);
  });

  it('还没迁成组件的中途停下（没有交出东西就要退出）：登记过的照样收掉', async () => {
    const seen: string[] = [];
    const s = setup([{ name: 'tasks' } as PendingComponent]);
    const { quiesce, defer } = s.toolsFor('tasks' as keyof Offers);
    defer(() => seen.push('关库'));
    quiesce(() => seen.push('停手'));
    await s.stop();
    expect(seen).toEqual(['停手', '关库']);
  });

  it('还没迁成组件的停了以后才登记的收尾：当场收掉，再抛错', async () => {
    const seen: string[] = [];
    const s = setup([{ name: 'tasks' } as PendingComponent]);
    const tools = s.toolsFor('tasks' as keyof Offers);
    await s.stop();
    const stopped = '组件「tasks」已停止，不可继续登记';
    expect(() => tools.defer(() => seen.push('关库'))).toThrow(stopped);
    expect(() => tools.quiesce(() => seen.push('停手'))).toThrow(stopped);
    expect(() => tools.drain(() => seen.push('收尾'))).toThrow(stopped);
    expect(seen).toEqual(['关库', '停手', '收尾']);
    expect(() => tools.bus.on('reply:end', () => seen.push('收到'))).toThrow(stopped);
    s.bus.emit('reply:end', ended);
    expect(seen).toHaveLength(3);
  });

  it('自己带着同样长上限的收尾先到：第一段不会再记一行超时', async () => {
    const seen: string[] = [];
    const own = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const s = setup(
      [
        component('faces', {
          start: (_, { quiesce }) => quiesce(() => own(20).then(() => seen.push('到上限'))),
        }),
      ],
      { quiesceMs: 20 },
    );
    await s.settled();
    const stopping = s.quiesce();
    // 到点时整个进程正停着：两个计时器一起到期，仍是先开始计时的先到
    const until = performance.now() + 40;
    while (performance.now() < until);
    await stopping;
    expect(seen).toEqual(['到上限']);
    expect(s.logged('components.stop_timeout')).toEqual([]);
  });

  it('互不相干的也一个停完再停下一个，后启动的先停', async () => {
    const seen: string[] = [];
    const closing = (name: string) =>
      component(name, {
        start: (_, { defer }) =>
          defer(async () => {
            seen.push(`${name} 开始`);
            await sleep(2);
            seen.push(`${name} 完`);
          }),
      });
    const s = setup([closing('a'), closing('b')]);
    await s.settled();
    await s.stop();
    expect(seen).toEqual(['b 开始', 'b 完', 'a 开始', 'a 完']);
  });

  it('哪一步抛错都只记日志，后面的照做', async () => {
    const seen: string[] = [];
    const s = setup([
      component('faces', {
        start: (_, { quiesce, drain, defer }) => {
          defer(() => seen.push('关库'));
          defer(boom('无法撤销登记'));
          quiesce(boom('无法停止'));
          drain(async () => Promise.reject(new Error('无法收尾')));
        },
      }),
      component('names', { start: (_, { defer }) => defer(() => seen.push('names 停了')) }),
    ]);
    await s.settled();
    await s.stop();
    expect(seen).toEqual(['names 停了', '关库']);
    expect(s.logged('components.stop_failed')).toEqual([
      { component: 'faces', stage: 'quiesce', error: 'Error: 无法停止' },
      { component: 'faces', stage: 'drain', error: 'Error: 无法收尾' },
      { component: 'faces', stage: 'defer', error: 'Error: 无法撤销登记' },
    ]);
    expect(s.lines).toEqual([]);
  });

  it('哪一步卡住了，到时限就不再等', async () => {
    const seen: string[] = [];
    const never = () => new Promise(() => {});
    const s = setup(
      [
        component('faces', {
          start: (_, { quiesce, drain, defer }) => {
            defer(() => seen.push('关库'));
            defer(never);
            quiesce(never);
            drain(never);
          },
        }),
      ],
      { quiesceMs: 5, drainMs: 5, deferMs: 5 },
    );
    await s.settled();
    await s.stop();
    expect(seen).toEqual(['关库']);
    expect(s.logged('components.stop_timeout').map(({ stage }) => stage)).toEqual([
      'quiesce',
      'drain',
      'defer',
    ]);
  });

  it('启动还没做完就退出：不等它，登记过的收掉，不算启动失败；还没启动的不再启动', async () => {
    const seen: string[] = [];
    const slow = gate();
    const s = setup([
      component('faces', {
        start: async (_, { defer }) => {
          defer(() => seen.push('关第一个库'));
          await slow.promise;
          defer(() => seen.push('关第二个库'));
        },
      }),
      component('names', { needs: ['clock'], start: () => seen.push('不该启动') }),
    ]);
    await sleep(1);
    const stopped = s.stop();
    s.provide('clock');
    await stopped;
    expect(seen).toEqual(['关第一个库']);
    slow.open();
    await sleep(5);
    expect(seen).toEqual(['关第一个库', '关第二个库']);
    expect(await s.started()).toEqual([]);
    expect(s.lines).toEqual([]);
    expect(s.logged('components.failed')).toEqual([]);
  });
});

describe('启动和退出撞在一起', () => {
  it('start 做完的同时开始退出：算没启动完，当场收掉，不等到最后一段；靠它的不启动', async () => {
    const seen: string[] = [];
    const s = setup([
      component('faces', {
        start: (_, { quiesce, defer }) => {
          defer(() => seen.push('关库'));
          quiesce(() => seen.push('停手'));
          void s.quiesce();
          return '脸';
        },
      }),
      component('names', { needs: ['faces'], start: () => seen.push('不该启动') }),
    ]);
    await waitUntil(() => seen.length === 2);
    expect(seen).toEqual(['停手', '关库']);
    expect(s.get('faces')).toBeUndefined();
    await s.stop();
    expect(seen).toEqual(['停手', '关库']);
    expect(s.lines).toEqual([]);
  });

  it('退出时还在启动、后来才登记的清理：也等它做完，再停它用着的', async () => {
    const seen: string[] = [];
    const slow = gate();
    const s = setup([
      component('db', { start: (_, { defer }) => defer(() => seen.push('db 停了')) }),
      component('faces', {
        needs: ['db'],
        start: async (_, { defer }) => {
          defer(async () => {
            // 收到一半时 start 往下走了，又开了一个库
            slow.open();
            await sleep(2);
          });
          await slow.promise;
          defer(async () => {
            await sleep(20);
            seen.push('关后来开的库');
          });
        },
      }),
    ]);
    await sleep(1);
    await s.stop();
    expect(seen).toEqual(['关后来开的库', 'db 停了']);
  });

  it('start 接住登记时抛的错、不停重试，一直有新的清理：等到总的上限就继续停别的，只记一次', async () => {
    const seen: string[] = [];
    let over = false;
    cleanups.push(async () => (over = true));
    const leaving = gate();
    const s = setup(
      [
        component('files', { start: (_, { defer }) => defer(() => seen.push('files 停了')) }),
        component('db', {
          needs: ['files'],
          start: (_, { defer }) => defer(() => seen.push('db 停了')),
        }),
        component('faces', {
          needs: ['db'],
          start: async (_, { defer }) => {
            await leaving.promise;
            // 每一项清理做到一半时又登记下一项：总有一项没做完，和机器快慢无关
            const again = () => {
              if (over) return;
              try {
                defer(async () => {
                  await sleep(1);
                  again();
                  await sleep(1);
                });
              } catch {
                // 不理会登记时抛的错
              }
            };
            again();
          },
        }),
      ],
      { lateMs: 60 },
    );
    await sleep(1);
    const stopped = s.stop();
    leaving.open();
    await stopped;
    expect(seen).toEqual(['db 停了', 'files 停了']);
    expect(s.logged('components.stop_timeout')).toEqual([{ component: 'faces', stage: 'late' }]);
  });
});

describe('总线', () => {
  it('当场照订阅的先后送；一个抛错、一个的 Promise 失败，别的照收，发出的一方不知道', async () => {
    const seen: string[] = [];
    const s = setup([
      component('faces', {
        start: (_, { bus }) => {
          bus.on('conversation:changed', boom('无法处理'));
        },
      }),
    ]);
    await s.settled();
    s.bus.on('conversation:changed', async () => Promise.reject(new Error('异步处理失败')));
    s.bus.on('conversation:changed', ({ conversationId }) => seen.push(`甲 ${conversationId}`));
    s.bus.on('conversation:changed', ({ conversationId }) => seen.push(`乙 ${conversationId}`));
    s.bus.on('reply:end', () => seen.push('别的事件'));

    s.bus.emit('conversation:changed', { conversationId: 'c1' });
    expect(seen).toEqual(['甲 c1', '乙 c1']);
    await waitUntil(() => s.logged('bus.listener_failed').length === 2);
    expect(s.logged('bus.listener_failed')).toEqual([
      { event: 'conversation:changed', component: 'faces', error: 'Error: 无法处理' },
      { event: 'conversation:changed', error: 'Error: 异步处理失败' },
    ]);
  });

  it('途中又发出的排在后面；途中撤掉的马上不收，新加的从下一个开始收', () => {
    const { bus } = setup([]);
    const seen: string[] = [];
    bus.on('reply:end', () => {
      seen.push('甲收到回复');
      bus.emit('conversation:changed', { conversationId: 'c1' });
      seen.push('甲发完');
      offSecond();
      bus.on('reply:end', () => seen.push('丁收到回复'));
      bus.on('conversation:changed', () => seen.push('丁收到标题'));
    });
    const offSecond = bus.on('reply:end', () => seen.push('乙收到回复'));
    bus.on('conversation:changed', () => seen.push('丙收到标题'));
    bus.on('reply:end', () => seen.push('丙收到回复'));

    bus.emit('reply:end', { conversationId: 'c1' });
    expect(seen).toEqual(['甲收到回复', '甲发完', '丙收到回复', '丙收到标题', '丁收到标题']);
  });
});

it('插件的 Context 里取不到底座和组件的东西，也收不到总线的事件', async () => {
  const s = setup([component('faces', { needs: ['webState'], start: () => '脸' })]);
  s.provide('webState');
  await s.settled();
  const plugins = createPluginHost({
    dirs: [],
    settings: () => {
      throw new Error('测试中不应调用');
    },
    feeds: () => {
      throw new Error('测试中不应调用');
    },
    logger: recordingLogger().logger,
    report: () => {},
    coreToolNames: [],
  });
  cleanups.push(() => plugins.dispose());
  const seen: unknown[] = [];
  await plugins.root.use({
    name: 'nosy',
    apply(ctx: Context) {
      for (const name of ['webState', 'faces']) {
        seen.push(ctx.get(name), ctx.get(`part:${name}`), ctx.get(`outcome:${name}`));
      }
      ctx.events.on('conversation:changed', () => seen.push('收到事件'));
    },
  });
  s.bus.emit('conversation:changed', { conversationId: 'c1' });
  expect(seen).toEqual(Array(6).fill(undefined));
});
