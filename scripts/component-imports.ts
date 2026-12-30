import path from 'node:path';
import type { Rule } from 'eslint';

// ESLint 的两条规则（在 eslint.config.js 里接上），管核心服务的底座和组件（ADR-0049）谁能引谁。照引用方的位置把路径算成仓库里的
// 哪个文件再判断，不认写法：主体多半叫 service.ts，同目录的文件引它时只写 ./service.js，按路径的字面认不出来

/** 组件的几张表。路径都是在 src/server/ 下的，不带扩展名 */
export type ComponentTables = {
  /**
   * 组件（components/ 下的文件名）→ 主体：有状态、由 createX 建出来的那个文件，不是给别处用的纯函数。加一个组件就加一行；
   * 忘了加时组件引不了自己的主体
   */
  bodies: Readonly<Record<string, string>>;
  /** 还没迁成组件、又用着某个组件的：照主体对待，能引别的主体的类型。迁完一个去掉一个 */
  notYet: readonly string[];
  /**
   * 组件的装配文件还能引值的：只有纯函数、常量的文件。写在这里等于说它不是主体，底座照样能引它；有状态的不能写进来。能放进
   * 主体里算的就放进主体，不写在这里
   */
  pure: readonly string[];
};

/** 引到了哪里：仓库里的一个文件（不带扩展名）；拼出来的路径只知道开头（prefix）；包、完全算不出来的是 undefined */
type Target = { file: string; prefix: boolean } | undefined;

const server = 'src/server/';
const components = `${server}components/`;

const messages = {
  body: '底座不得引用组件。需要其能力时，改为由组件在启动时登记；通知经总线（src/server/bus.ts）发送',
  bodies:
    '组件之间仅允许 import type（须写成 import type { X }）。需要其他组件提供的能力时，写入 needs 或 optional',
  components:
    '组件（src/server/components/）仅允许 main.ts 与测试引用。底座与组件主体所需的类型须置于 components/ 之外（如 src/server/bus.ts）',
  assembly:
    '组件的装配文件仅可从自身主体与 component.ts 引入值，其余仅允许 import type（须写成 import type { X }）。主体须列入 eslint.config.js 的 componentTables.bodies；其他组件提供的能力写入 needs 或 optional；纯函数文件列入 componentTables.pure',
  list: '组件清单仅可引用 components/ 中的组件，其余仅允许 import type',
  host: '组件宿主不得引用具体组件，清单由 main.ts 传入',
};

/** 哪个文件（在仓库里的路径，不带扩展名）引了哪里：不许时给出为什么 */
function problemOf(
  from: string,
  to: Target,
  typeOnly: boolean,
  { bodies, notYet, pure }: ComponentTables,
): keyof typeof messages | undefined {
  const reaches = (file: string) =>
    to !== undefined && (to.prefix ? file.startsWith(to.file) : file === to.file);
  const inComponents =
    to !== undefined &&
    (to.file.startsWith(components) || (to.prefix && components.startsWith(to.file)));
  const bodyFiles = new Map(Object.entries(bodies).map(([name, body]) => [name, server + body]));
  const reachesBody = [...bodyFiles.values()].some(reaches);

  if (from === `${components}host`) {
    if (inComponents && !reaches(`${components}component`)) return 'host';
    return reachesBody ? 'body' : undefined;
  }
  if (from === `${components}index`) return typeOnly || inComponents ? undefined : 'list';
  if (from.startsWith(components)) {
    if (typeOnly) return undefined;
    const own = bodyFiles.get(from.slice(components.length));
    const allowed = [
      `${components}component`,
      ...(own ? [own] : []),
      ...pure.map((f) => server + f),
    ];
    return to && !to.prefix && allowed.includes(to.file) ? undefined : 'assembly';
  }
  if (from === `${server}main`) return !inComponents && reachesBody ? 'body' : undefined;
  if (inComponents) return 'components';
  if (!reachesBody) return undefined;
  const like = [...bodyFiles.values(), ...notYet.map((file) => server + file)];
  if (!like.includes(from)) return 'body';
  return typeOnly ? undefined : 'bodies';
}

/** 语法树里用得到的几样 */
type Source = {
  type: string;
  value?: unknown;
  quasis?: Array<{ value: { cooked?: string | null } }>;
};
type Referring = Rule.Node & {
  source?: Source | null;
  importKind?: string;
  exportKind?: string;
  id?: Source;
  moduleReference?: { type: string; expression?: Source };
};

const withoutExtension = (file: string) => file.replace(/\.[cm]?[jt]sx?$/, '');

/** 谁能引谁。root 是仓库的根目录；测试文件不受限，由配置排除 */
export function componentImports(root: string, tables: ComponentTables): Rule.RuleModule {
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
  return {
    meta: { type: 'problem', schema: [], messages },
    create(context) {
      const from = withoutExtension(relative(context.filename));

      function targetOf(source: Source): Target {
        const [first, ...rest] = source.quasis ?? [];
        const text = first ? first.value.cooked : source.value;
        if (typeof text !== 'string' || !/^\.{0,2}\/|^\.{1,2}$/.test(text)) return undefined;
        const file = path.resolve(path.dirname(context.filename), text);
        if (rest.length === 0) return { file: withoutExtension(relative(file)), prefix: false };
        return { file: relative(file) + (text.endsWith('/') ? '/' : ''), prefix: true };
      }
      function check(node: Rule.Node, source: Source | null | undefined, typeOnly: boolean): void {
        if (!source) return;
        const messageId = problemOf(from, targetOf(source), typeOnly, tables);
        if (messageId) context.report({ node, messageId });
      }

      return {
        // import { type X } 在 verbatimModuleSyntax 下运行时仍会 import 那个模块，算引值
        ImportDeclaration: (node: Referring) =>
          check(node, node.source, node.importKind === 'type'),
        ExportNamedDeclaration: (node: Referring) =>
          check(node, node.source, node.exportKind === 'type'),
        ExportAllDeclaration: (node: Referring) =>
          check(node, node.source, node.exportKind === 'type'),
        ImportExpression: (node: Referring) => check(node, node.source, false),
        // 写在类型里的 import('…').X
        TSImportType: (node: Referring) => check(node, node.source, true),
        // import x = require('…')
        TSImportEqualsDeclaration: (node: Referring) =>
          check(node, node.moduleReference?.expression, node.importKind === 'type'),
        // declare module '…'：往那个文件的类型里补东西
        TSModuleDeclaration(node: Referring) {
          if (node.id?.type === 'Literal') check(node, node.id, true);
        },
      };
    },
  };
}

/**
 * 不往 cordis 的类型里加东西（declare module 'cordis'）：那是全局的，插件的作者会在 ctx 上看到核心服务内部的名字。只有插件的
 * 入口文件（src/plugin-api.ts）可以，由配置排除
 */
export const noCordisAugmentation: Rule.RuleModule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      cordis:
        '不得扩展 cordis 的类型声明：该声明全局生效，插件作者会在 ctx 上看到。供插件使用的写入 src/plugin-api.ts，组件提供的写入 components/component.ts 的 Offers',
    },
  },
  create: (context) => ({
    TSModuleDeclaration(node: Referring) {
      if (node.id?.type === 'Literal' && /^cordis(\/|$)/.test(String(node.id.value))) {
        context.report({ node, messageId: 'cordis' });
      }
    },
  }),
};
