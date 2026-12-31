import { Context, type Fiber } from 'cordis';
import type { Logger } from '../../core/index.js';
import type { Bus } from '../bus.js';
import { within } from '../within.js';
import type {
  Component,
  ComponentTools,
  Foundation,
  Offers,
  PendingComponent,
} from './component.js';

// 组件宿主（ADR-0049）：照清单启动、停止核心服务的组件，管总线。自己的一个 cordis Context，和插件宿主的分开：cordis 拦不住
// 没声明的依赖，合用一个时插件取得到数据库。核心服务里只有这里和 plugin-host/ 引 cordis。
//
// cordis 管三样：要的东西到齐了启动、停一个组件之前先等用着它的停完、送事件。它做不到、在这里补上的：
// - 缺东西、互相依赖时它一直等，不报错：这里自己算谁启动不了、为什么（见 verdict）；
// - 它的依赖都是必需的：可有可无的，等的是另一个名字，那样东西一有结果就给出（见 outcomeKey）；
// - 它停一个组件时，里面登记的清理同时跑：这里另记一份，倒着一个一个做（见 release）；
// - 它要等 start 做完才肯停：超时、退出时这里不再等 start，后来再登记的当场清掉（见 toolsOf）。

/** 各处的时限（毫秒） */
const defaultTiming = {
  /** 一个组件启动最多多久，超过算启动失败；同插件的安装 */
  startMs: 60_000,
  /** 启动核心服务时最多等组件启动多久；没启动好的，启动好以后再接上 */
  settleMs: 10_000,
  /**
   * 退出的第一段一共最多多久。和确认按钮自己的上限（telegram/confirm.ts 的 closeGraceMs）一样长，总是它先到：together 先开始
   * 各项收尾、再开始计时，它一开始就计时。所以它没等到时只有它自己的那一行日志，不会再多一行 components.stop_timeout
   */
  quiesceMs: 10_000,
  /** 第二段在会话管理关了以后最多再等多久：会话和 Telegram 的宽限期各是 10 秒，比它们长一些 */
  drainMs: 15_000,
  /** 一项清理最多多久 */
  deferMs: 10_000,
  /** 停止时等「组件停了以后才登记的收尾」，全部组件加起来最多多久 */
  lateMs: 15_000,
};

export type ComponentHost = {
  /** 底座用的总线：订阅不会自动撤销 */
  readonly bus: Bus;
  /** 底座建好了一样东西，交给要它的组件；还没迁成组件的（见 declareComponent）也这样交 */
  provide<N extends keyof (Foundation & Offers)>(name: N, value: (Foundation & Offers)[N]): void;
  /** 这样东西这次不会有（如关着网页服务时没有 webState）：少不了它的组件不启用 */
  without(name: keyof (Foundation & Offers)): void;
  /**
   * 还没迁成组件的，main.ts 里那一块用的：和组件的 start 第二个参数一样的一套，照样分段停、照样占住端口以后才做 run 登记的事。
   * 调用的那一刻起算启动好了，停的时候照这个先后倒着来：它用着的要先调。一块调一次，迁成组件时整块挪进 start
   */
  toolsFor(name: keyof Offers): ComponentTools;
  /** 等此刻启动得了的都有结果（启动好、启动失败），最多 10 秒，到时还没启动好的在终端说一声；还等着底座的不算 */
  settled(): Promise<void>;
  /** 一个组件给出的东西；没启动好、停了时没有。给工具和还没迁成组件的模块用，组件之间写在 needs 里 */
  get<N extends keyof Offers>(name: N): Offers[N] | undefined;
  /**
   * 等一个组件有结果，给出它此刻给出的东西（同 get，没启动时没有）；开始退出以后不再等。给插件宿主用：插件在自己安装的时候就
   * 会用到；main.ts 安装插件之前也用它等记忆
   */
  outcome<N extends keyof Offers>(name: N): Promise<Offers[N] | undefined>;
  /** 占住端口了：各组件做 tools.run 登记的事；之后才启动好的，启动好就做 */
  run(): void;
  /**
   * 底座都交完了以后调一次：等全部组件有结果，核对谁没启动。返回打到终端的几句，都启动了时是空的；按配置不启用的不算。
   * 该交没交的也在这时发现，算缺少；还没迁成组件的该交没交，自己也列进去
   */
  started(): Promise<string[]>;
  /** 退出的第一段：全部组件不再接新的工作，正在启动的不再等。做完之前不要关会话管理 */
  quiesce(): Promise<void>;
  /** 第二段：和会话管理的关闭同时调，把它的 Promise 交进来；等进行中的工作收尾 */
  drain(sessionsClosed: Promise<unknown>): Promise<void>;
  /** 最后一段：照依赖倒序，一个组件停完再停下一个。前两段没做过的先补上 */
  stop(): Promise<void>;
};

/** 一个组件这次运行的情况。over：停了、启动失败了，再登记什么都不算。还没迁成组件的没有中文名，title 是代码里的名字 */
type Instance = {
  component: Pick<Component, 'name' | 'title'>;
  state: 'waiting' | 'starting' | 'started' | 'over';
  /** 不再等它启动 */
  abandon: () => void;
  given?: unknown;
  subscriptions: Array<() => void>;
  quiesces: Array<() => unknown>;
  drains: Array<(sessionsClosed: Promise<void>) => unknown>;
  defers: Array<() => unknown>;
  runs: Array<() => unknown>;
};

/** 一个组件启动不了：off 是按配置不启用，reason 是没启动的原因 */
type Verdict = { off: true } | { off: false; reason: string };

/** cordis 里的两个名字：有了这样东西；这样东西有了结果（没有时给的是 undefined），可有可无的依赖等的是它 */
const partKey = (name: string) => `part:${name}`;
const outcomeKey = (name: string) => `outcome:${name}`;

/** 抛出来的什么都可能是，有的一转成文字就又抛错（如没有原型的对象）：那样的只说未知错误 */
function textOf(error: unknown, ofError: (error: Error) => string): string {
  try {
    return error instanceof Error ? ofError(error) : String(error);
  } catch {
    return '未知错误';
  }
}
const describe = (error: unknown) => textOf(error, ({ name, message }) => `${name}: ${message}`);

// 终端里把组件叫「模块」；代码、文档、日志里都叫组件

/** 给人看的原因：错误的说明，去掉空行。可以有好几行 */
const reasonOf = (error: unknown) =>
  textOf(error, ({ message }) => message)
    .trim()
    .replace(/\s*\n/g, '\n');

/** 终端里的一句：前面是固定的字，后面接原因。原因有好几行时，后面的行和第一行对齐（汉字占两格） */
function withReason(prefix: string, reason: string): string {
  const width = [...prefix].reduce((sum, char) => sum + (char >= '\u2e80' ? 2 : 1), 0);
  return prefix + reason.replaceAll('\n', `\n${' '.repeat(width)}`);
}
const nameOf = ({ title }: Pick<Component, 'title'>) => `[模块：${title}]`;

export function createComponentHost({
  components: list,
  logger,
  report,
  timing = {},
}: {
  /** 组件的清单（index.ts）；先后不影响启动 */
  components: ReadonlyArray<Component | PendingComponent>;
  logger: Logger;
  /** 打到终端的一句；原因有好几行时里面带换行 */
  report: (line: string) => void;
  /** 测试里换短的 */
  timing?: Partial<typeof defaultTiming>;
}): ComponentHost {
  const limits = { ...defaultTiming, ...timing };
  const components = list.filter((item): item is Component => item.start !== undefined);
  /** 还没迁成组件的 → 交来的东西 */
  const pending = new Map<string, unknown>(
    list.filter(({ start }) => start === undefined).map(({ name }) => [name, undefined]),
  );
  const root = new Context();
  const busOf = createBus(root, logger);
  const instances = new Map<string, Instance & { component: Component }>();
  const fibers: Fiber[] = [];
  /** 开始启动过的，照先后，连同还没迁成组件的（见 toolsFor）。用着别的组件的，总比它用的那个晚开始 */
  const begun: Array<{ instance: Instance; stop: () => Promise<void> }> = [];
  /** 底座的东西交代过的：交了、说了这次没有、到最后都没交代 */
  const declared = new Map<string, 'given' | 'absent' | 'forgotten'>();
  /** 自己启动失败的（含互相依赖的）：组件名 → 原因 */
  const failures = new Map<string, string>();
  /** 启动不了、已经给出结果的组件 */
  const passedOver = new Set<string>();
  /** 有人在等结果的组件（见 outcome） */
  const awaited = new Map<string, PromiseWithResolvers<void>>();
  let running = false;
  /** 开始退出了 */
  let leaving = false;
  let quiescing: Promise<void> | undefined;
  /** 组件停了以后才登记的收尾，正在做的（见 toolsOf）→ 是哪个组件的 */
  const late = new Map<Promise<void>, string>();
  /** 停止时还能为它们等多久 */
  let lateLeft = limits.lateMs;

  function settlePart(name: string, how: 'given' | 'absent' | 'forgotten'): void {
    if (instances.has(name)) throw new Error(`底座依赖项 ${name} 与组件重名`);
    if (declared.has(name)) throw new Error(`底座依赖项 ${name} 重复声明`);
    declared.set(name, how);
  }

  // ─── 谁启动不了 ───

  /** 一样东西（底座的、组件给出的）这次有没有：没有时说明为什么；已经有了、还说不准时是 undefined */
  function verdict(name: string): Verdict | undefined {
    const failure = failures.get(name);
    if (failure !== undefined) return { off: false, reason: failure };
    const instance = instances.get(name);
    if (!instance) {
      const how = declared.get(name);
      if (how === 'absent') return { off: true };
      return how === 'forgotten' ? { off: false, reason: `缺少依赖项 ${name}` } : undefined;
    }
    const missing = instance.component.needs.flatMap((need) => {
      const result = verdict(need);
      return result ? [{ need, result }] : [];
    });
    // 要的里有一样按配置就没有：不管别的怎样都不会启动，不用告警
    if (missing.some(({ result }) => result.off)) return { off: true };
    const [first] = missing;
    if (!first) return undefined;
    const dependency = instances.get(first.need);
    return dependency
      ? { off: false, reason: `依赖的模块「${dependency.component.title}」未启动` }
      : first.result;
  }

  /** 启动不了的组件也算有了结果：放行把它写在 optional 里的 */
  function passOver(): void {
    for (const name of instances.keys()) {
      if (passedOver.has(name) || !verdict(name)) continue;
      passedOver.add(name);
      root.provide(outcomeKey(name), undefined);
    }
  }

  /** reason 是终端里的说法；logged 是日志里的，压成一行 */
  function fail(
    component: Pick<Component, 'name' | 'title'>,
    reason: string,
    logged = reason,
  ): void {
    const { name } = component;
    failures.set(name, reason);
    logger.error({ component: name, error: logged.replace(/\s+/g, ' ') }, 'components.failed');
    report(withReason(`${nameOf(component)} 启动失败：`, reason));
    passOver();
  }

  // ─── 启动 ───

  /** 要的到齐了：启动一个组件。失败时抛给 cordis，由它停掉这个组件（见 release） */
  async function start(instance: Instance & { component: Component }, ctx: Context): Promise<void> {
    if (leaving) return;
    const { component } = instance;
    const { name, needs, optional = [] } = component;
    instance.state = 'starting';
    begun.push({ instance, stop: () => ctx.fiber.dispose() });
    ctx.effect(() => () => release(instance));
    const parts = Object.fromEntries([
      ...needs.map((need) => [need, ctx.get(partKey(need))]),
      ...optional.map((option) => [option, ctx.get(outcomeKey(option))]),
    ]);
    // 不再等 start：到时了，或者要退出了
    const gaveUp = Promise.withResolvers<never>();
    instance.abandon = () => gaveUp.reject(new Error('核心服务正在退出'));
    const timer = setTimeout(() => gaveUp.reject(new Error('启动超时（1 分钟）')), limits.startMs);
    try {
      const starting = component.start(parts as never, toolsOf(instance));
      const given = await Promise.race([starting, gaveUp.promise]);
      // 做完的同时开始退出了：前两段没轮到它，照没启动完收
      if (leaving) throw new Error('核心服务正在退出');
      instance.given = given;
    } catch (error) {
      instance.state = 'over';
      const reason = reasonOf(error);
      // 退出时不再等的不算失败
      if (!leaving) fail(component, reason);
      // 另建一个错误交给 cordis：原来的转不成文字时 cordis 自己先出错，这个组件就一直停在启动中、也不收
      throw new Error(reason, { cause: error });
    } finally {
      clearTimeout(timer);
    }
    instance.state = 'started';
    ctx.provide(partKey(name), instance.given);
    ctx.provide(outcomeKey(name), instance.given);
    if (running) for (const work of instance.runs.splice(0)) void perform(instance, work);
  }

  /** 做一件 tools.run 登记的事；开始退出以后不再做 */
  async function perform({ component }: Instance, work: () => unknown): Promise<void> {
    if (leaving) return;
    try {
      await work();
    } catch (error) {
      logger.error({ component: component.name, error: describe(error) }, 'components.run_failed');
      if (!leaving) report(withReason(`${nameOf(component)} 后续初始化失败：`, reasonOf(error)));
    }
  }

  /** 交给组件的那几个登记用的函数 */
  function toolsOf(instance: Instance): ComponentTools {
    /**
     * 登记一项收尾。已经停了的（启动超时、退出以后 start 还在跑）不会再有人来收：当场收掉，再抛错，不让 start 往下走
     */
    const register = <T>(list: T[], item: T, settle: () => unknown): void => {
      if (instance.state !== 'over') {
        list.push(item);
        return;
      }
      const settling = together('late', [{ instance, job: settle }], limits.deferMs);
      late.set(settling, instance.component.name);
      void settling.then(() => late.delete(settling));
      throw new Error(`组件「${instance.component.title}」已停止，不可继续登记`);
    };
    const bus = busOf(instance.component.name);
    return {
      bus: {
        on(name, listener) {
          const off = bus.on(name, listener);
          register(instance.subscriptions, off, off);
          return off;
        },
        emit: bus.emit,
      },
      logger,
      quiesce: (stop) => register(instance.quiesces, stop, stop),
      drain: (settle) => register(instance.drains, settle, () => settle(Promise.resolve())),
      defer: (cleanup) => register(instance.defers, cleanup, cleanup),
      run(work) {
        if (running && instance.state === 'started') void perform(instance, work);
        else instance.runs.push(work);
      },
    };
  }

  // ─── 停止 ───

  /** 几件收尾同时开始，from 兑现以后最多再等 ms 毫秒；抛错、到时没做完都只记日志 */
  async function together(
    stage: 'quiesce' | 'drain' | 'defer' | 'late',
    jobs: ReadonlyArray<{ instance: Instance; job: () => unknown }>,
    ms: number,
    from: Promise<void> = Promise.resolve(),
  ): Promise<void> {
    const unfinished = new Set(jobs);
    const all = Promise.all(
      jobs.map(async (item) => {
        try {
          await item.job();
        } catch (error) {
          const { name } = item.instance.component;
          logger.error(
            { component: name, stage, error: describe(error) },
            'components.stop_failed',
          );
        }
        unfinished.delete(item);
      }),
    );
    await from;
    await within(all, ms);
    for (const { instance } of unfinished) {
      logger.warn({ component: instance.component.name, stage }, 'components.stop_timeout');
    }
  }

  const quiesceJobs = (instance: Instance) =>
    instance.quiesces.splice(0).map((job) => ({ instance, job }));
  const drainJobs = (instance: Instance, sessionsClosed: Promise<void>) =>
    instance.drains.splice(0).map((settle) => ({ instance, job: () => settle(sessionsClosed) }));

  /**
   * 停一个组件：撤掉订阅，再倒着一个一个做清理。cordis 停它时调（停止、启动失败），还没迁的停止时直接调。前两段在退出时已经做过；
   * 启动失败的没有，这里补上（它还没有接过活，没有回复要等）
   */
  async function release(instance: Instance): Promise<void> {
    instance.state = 'over';
    for (const off of instance.subscriptions.splice(0)) off();
    await together('quiesce', quiesceJobs(instance), limits.quiesceMs);
    await together('drain', drainJobs(instance, Promise.resolve()), limits.drainMs);
    for (let job = instance.defers.pop(); job; job = instance.defers.pop()) {
      await together('defer', [{ instance, job }], limits.deferMs);
    }
  }

  /** 启动好的，照启动的先后 */
  const startedOnes = () =>
    begun.map(({ instance }) => instance).filter(({ state }) => state === 'started');

  /** 倒着依次开始，不等前一个做完：用着别的组件的先停，不会再给它用着的那个派新的活（如 worker 写事件经任务） */
  function quiesce(): Promise<void> {
    leaving = true;
    quiescing ??= together(
      'quiesce',
      startedOnes().toReversed().flatMap(quiesceJobs),
      limits.quiesceMs,
    );
    for (const { state, abandon } of instances.values()) if (state === 'starting') abandon();
    for (const { resolve } of awaited.values()) resolve();
    return quiescing;
  }

  function drain(sessionsClosed: Promise<unknown>): Promise<void> {
    const closed = sessionsClosed.then(
      () => {},
      () => {},
    );
    const jobs = startedOnes()
      .toReversed()
      .flatMap((instance) => drainJobs(instance, closed));
    return together('drain', jobs, limits.drainMs, closed);
  }

  /**
   * 等后来才登记的收尾都做完，等的时候又登记的也算。start 接住登记时抛的错、不停重试时一直有新的进来，所以另有总的上限，
   * 用完了以后停别的组件时也不再等
   */
  async function settleLate(): Promise<void> {
    if (late.size === 0 || lateLeft <= 0) return;
    const from = performance.now();
    const settled = async () => {
      while (late.size > 0 && lateLeft > 0) await Promise.all(late.keys());
    };
    await within(settled(), lateLeft);
    // 还有没做完的就是等到上限了
    lateLeft = late.size > 0 ? 0 : lateLeft - (performance.now() - from);
    for (const component of new Set(late.values())) {
      logger.warn({ component, stage: 'late' }, 'components.stop_timeout');
    }
  }

  /** 等到没有正在启动的，启动失败的也收完了 */
  async function idle(): Promise<void> {
    while (fibers.some((fiber) => fiber.inertia)) await Promise.allSettled(fibers);
  }

  // ─── 照清单登记 ───

  const instanceOf = <C extends Instance['component']>(component: C) => ({
    component,
    state: 'waiting' as Instance['state'],
    abandon: () => {},
    subscriptions: [],
    quiesces: [],
    drains: [],
    defers: [],
    runs: [],
  });
  for (const component of components) {
    if (instances.has(component.name)) throw new Error(`组件名称 ${component.name} 重复`);
    instances.set(component.name, instanceOf(component));
  }
  const cycles = components.flatMap((component) => {
    const titles = cycleOf(component, components)?.map(({ title }) => title);
    return titles ? [{ component, cycle: `循环依赖（${titles.join(' → ')}）` }] : [];
  });
  // 先全部记下再告警：算谁启动不了时，遇到还没记下的一圈会一直绕
  for (const { component, cycle } of cycles) failures.set(component.name, cycle);
  for (const { component, cycle } of cycles) fail(component, `模块${cycle}`, cycle);
  for (const instance of instances.values()) {
    const { name, needs, optional = [] } = instance.component;
    if (failures.has(name)) continue;
    fibers.push(
      root.use({
        name,
        inject: [...needs.map(partKey), ...optional.map(outcomeKey)],
        apply: (ctx: Context) => start(instance, ctx),
      }),
    );
  }

  function get<N extends keyof Offers>(name: N): Offers[N] | undefined {
    const instance = instances.get(name);
    if (!instance) return pending.get(name) as never;
    return instance.state === 'started' ? (instance.given as never) : undefined;
  }

  return {
    bus: busOf(),
    provide(name, value) {
      settlePart(name, 'given');
      if (pending.has(name)) pending.set(name, value);
      root.provide(partKey(name), value);
      root.provide(outcomeKey(name), value);
    },
    without(name) {
      settlePart(name, 'absent');
      root.provide(outcomeKey(name), undefined);
      passOver();
    },
    toolsFor(name) {
      if (!pending.has(name)) throw new Error(`${name} 不是未迁移的组件`);
      if (begun.some(({ instance }) => instance.component.name === name)) {
        throw new Error(`组件 ${name} 重复接入`);
      }
      const instance: Instance = { ...instanceOf({ name, title: name }), state: 'started' };
      begun.push({ instance, stop: () => release(instance) });
      return toolsOf(instance);
    },
    async settled() {
      await within(idle(), limits.settleMs);
      const slow = [...instances.values()].filter(({ state }) => state === 'starting');
      if (slow.length === 0) return;
      logger.warn(
        { components: slow.map(({ component }) => component.name) },
        'components.still_starting',
      );
      for (const { component } of slow) {
        report(`${nameOf(component)} 尚未启动完成，转为后台继续启动`);
      }
    },
    get,
    async outcome(name) {
      if (leaving) return get(name);
      let waiting = awaited.get(name);
      if (!waiting) {
        waiting = Promise.withResolvers<void>();
        awaited.set(name, waiting);
        const { resolve } = waiting;
        root.use({ name: `${name} 的结果`, inject: [outcomeKey(name)], apply: () => resolve() });
      }
      await waiting.promise;
      return get(name);
    },
    run() {
      running = true;
      for (const instance of startedOnes()) {
        for (const work of instance.runs.splice(0)) void perform(instance, work);
      }
    },
    async started() {
      const wanted = components.flatMap(({ needs, optional = [] }) => [...needs, ...optional]);
      for (const name of new Set([...wanted, ...pending.keys()])) {
        if (instances.has(name) || declared.has(name)) continue;
        settlePart(name, 'forgotten');
        logger.error({ part: name }, 'components.part_missing');
        root.provide(outcomeKey(name), undefined);
      }
      passOver();
      await idle();
      if (leaving) return [];
      const results = components.map((component) => ({
        component,
        result: verdict(component.name),
      }));
      const off = results.filter(({ result }) => result?.off);
      const notStarted = results.flatMap(({ component, result }) =>
        result && !result.off ? [{ component, reason: result.reason }] : [],
      );
      logger.info(
        {
          started: results.length - off.length - notStarted.length,
          notStarted: notStarted.map(({ component }) => component.name),
          off: off.map(({ component }) => component.name),
        },
        'components.ready',
      );
      // 还没迁成组件的没有中文名，写代码里的名字
      const omitted = [...pending.keys()]
        .filter((name) => declared.get(name) === 'forgotten')
        .map((name) => ({
          component: { title: name, affects: '此模块的功能在本次运行中均不可用' },
          reason: '装配时遗漏此模块，属于代码错误',
        }));
      const listed = [...omitted, ...notStarted];
      if (listed.length === 0) return [];
      return [
        `启动完成，${listed.length} 个模块未启动：`,
        ...listed.flatMap(({ component, reason }) => [
          `  ${nameOf(component)}`,
          withReason('    原因：', reason),
          `    影响：${component.affects}`,
        ]),
      ];
    },
    quiesce,
    drain,
    async stop() {
      await quiesce();
      await drain(Promise.resolve());
      for (const { stop } of begun.toReversed()) {
        await stop();
        // 它后来才登记的也收完，再停它用着的、关底座的库
        await settleLate();
      }
    },
  };
}

/** 从一个组件出发、沿 needs 和 optional 又回到它自己的最短一圈（首尾都是它）；没有时是 undefined */
function cycleOf(from: Component, components: readonly Component[]): Component[] | undefined {
  const seen = new Set<Component>();
  const paths = [[from]];
  // 边走边往后加：先走短的
  for (const path of paths) {
    const { needs, optional = [] } = path.at(-1)!;
    for (const name of [...needs, ...optional]) {
      const next = components.find((component) => component.name === name);
      if (next === from) return [...path, from];
      if (!next || seen.has(next)) continue;
      seen.add(next);
      paths.push([...path, next]);
    }
  }
  return undefined;
}

/**
 * 总线（规矩见 bus.ts 的 Bus），用 cordis 送事件。返回按订阅者建总线的函数：日志里写明是哪个组件的，底座的不写
 */
function createBus(root: Context, logger: Logger): (component?: string) => Bus {
  // 派发途中又发出的排在这里。cordis 是当场就送：后订阅的会先收到后发出的
  const queue: Array<() => void> = [];
  let sending = false;
  return (component) => ({
    on(name, listener) {
      const failed = (error: unknown) =>
        logger.error(
          { event: name, ...(component ? { component } : {}), error: describe(error) },
          'bus.listener_failed',
        );
      // 订阅者抛的错在这里接住：cordis 会合起来抛给发出的一方
      const off = root.events.on(name, (event: never) => {
        try {
          Promise.resolve(listener(event)).catch(failed);
        } catch (error) {
          failed(error);
        }
      });
      return () => void off();
    },
    emit(name, event) {
      queue.push(() => root.events.emit(name, event));
      if (sending) return;
      sending = true;
      try {
        for (let send = queue.shift(); send; send = queue.shift()) send();
      } finally {
        sending = false;
      }
    },
  });
}
